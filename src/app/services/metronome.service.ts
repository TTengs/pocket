import { Injectable, NgZone, OnDestroy, inject } from '@angular/core';

export interface ScheduledClick {
  /** Time on the caller's clock (ms). */
  atMs: number;
  accent: boolean;
}

/** How often the scheduler runs, and how far ahead it hands clicks to Web Audio. */
const TICK_MS = 20;
const LOOKAHEAD_MS = 120;
/** Clicks that are this late (e.g. after a hiccup) are skipped rather than played out of time. */
const MAX_LATE_MS = 40;
const CLICK_MS = 60;

/**
 * Plays metronome clicks with Web Audio, scheduled against an external clock (e.g. the
 * recording's position), so they stay in time with music that isn't played through Web Audio.
 */
@Injectable({ providedIn: 'root' })
export class MetronomeService implements OnDestroy {
  private readonly ngZone = inject(NgZone);
  private ctx: AudioContext | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private pending: ScheduledClick[] = [];
  private sources: OscillatorNode[] = [];
  private onDone: (() => void) | null = null;

  /**
   * Plays the clicks. `clock` returns the current time on the clicks' clock in ms; `volume` the
   * click volume 0..1. `done` runs after the last click has been handed to Web Audio. `rate` is
   * how fast the clock runs compared to real time (e.g. 0.5 for a recording at half speed).
   */
  public schedule(
    clicks: readonly ScheduledClick[],
    clock: () => number,
    volume: () => number,
    done?: () => void,
    rate: () => number = () => 1,
  ): void {
    this.cancel();
    const ctx = this.context();
    void ctx.resume();
    this.pending = [...clicks].sort((a, b) => a.atMs - b.atMs);
    this.onDone = done ?? null;
    const run = () => {
      const now = clock();
      const ctxNow = ctx.currentTime;
      const speed = rate() > 0 ? rate() : 1;
      while (this.pending.length > 0 && this.pending[0].atMs <= now + LOOKAHEAD_MS * speed) {
        const click = this.pending.shift()!;
        // Real time until the click.
        const delay = (click.atMs - now) / speed;
        if (delay >= -MAX_LATE_MS) {
          this.click(ctxNow + Math.max(0, delay) / 1000, click.accent, volume());
        }
      }
      if (this.pending.length === 0) {
        this.stopTimer();
        const fn = this.onDone;
        this.onDone = null;
        fn?.();
      }
    };
    this.ngZone.runOutsideAngular(() => {
      this.timer = setInterval(run, TICK_MS);
    });
    run();
  }

  /** Stops clicks that are pending or already handed to Web Audio. */
  public cancel(): void {
    this.stopTimer();
    this.pending = [];
    this.onDone = null;
    for (const source of this.sources.splice(0)) {
      try {
        source.stop();
      } catch {
        // Already stopped.
      }
    }
  }

  public ngOnDestroy(): void {
    this.cancel();
    void this.ctx?.close();
  }

  private context(): AudioContext {
    this.ctx ??= new AudioContext({ latencyHint: 'interactive' });
    return this.ctx;
  }

  private stopTimer(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private click(at: number, accent: boolean, volume: number): void {
    const ctx = this.context();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.value = accent ? 1_600 : 1_000;
    const peak = Math.max(0.0001, Math.min(1, volume) * (accent ? 0.5 : 0.35));
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(peak, at + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + CLICK_MS / 1000);
    osc.connect(gain).connect(ctx.destination);
    osc.start(at);
    osc.stop(at + CLICK_MS / 1000 + 0.01);
    this.sources.push(osc);
    osc.onended = () => {
      this.sources = this.sources.filter((s) => s !== osc);
      gain.disconnect();
    };
  }
}
