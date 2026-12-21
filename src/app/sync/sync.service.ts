import { DestroyRef, Injectable, NgZone, computed, effect, inject, signal, untracked } from '@angular/core';
import type * as alphaTab from '@coderline/alphatab';
import { SpotifyPlayerService } from '../spotify/spotify-player.service';
import { AlphaTabService } from '../tab/alphatab.service';
import {
  Anchor,
  SongSyncSettings,
  TapPoint,
  buildAnchors,
  clampLatency,
  effectiveBpm,
  isValidBpm,
  mediaToReported,
  reportedToMedia,
  scoreToMedia,
  songSettingsKey,
  toFlatSyncPoints,
} from './timing';

/** Position updates pushed to alphaTab while playing. */
const UPDATE_INTERVAL_MS = 50;
/** Stop the cursor this far before the end of the tab so alphaTab doesn't "finish" and rewind. */
const END_GUARD_MS = 30;
/** A seek request from alphaTab is only honoured this long after the user pressed a beat. */
const USER_SEEK_WINDOW_MS = 1_500;
const LATENCY_KEY = 'pocket.latencyMs';

const DEFAULT_SONG_SETTINGS: SongSyncSettings = { bpmOverride: null, startOffsetMs: 0 };

/**
 * Bridges Spotify playback and the alphaTab cursor.
 *
 * - Implements alphaTab's `IExternalMediaHandler` on top of the Spotify player, so clicking a
 *   beat seeks Spotify and alphaTab never plays audio itself.
 * - Pushes the (interpolated, latency corrected) Spotify position into alphaTab every 50 ms.
 * - Owns the sync settings (BPM override, start offset, latency) and turns them into alphaTab
 *   sync points through the pure timing module.
 */
@Injectable({ providedIn: 'root' })
export class SyncService {
  private readonly spotify = inject(SpotifyPlayerService);
  private readonly tab = inject(AlphaTabService);
  private readonly zone = inject(NgZone);

  /** Global latency correction in ms (positive = cursor waits, e.g. for Bluetooth). */
  readonly latencyMs = signal(clampLatency(Number(localStorage.getItem(LATENCY_KEY) ?? 0)));
  readonly bpmOverride = signal<number | null>(null);
  readonly startOffsetMs = signal(0);
  /** Reserved for a future tap-to-sync feature; inserted between the start and end anchors. */
  readonly taps = signal<TapPoint[]>([]);

  readonly fileBpm = computed(() => this.tab.timeline()?.fileBpm ?? null);
  readonly effectiveBpm = computed(() => {
    const file = this.fileBpm();
    return file === null ? this.bpmOverride() : effectiveBpm(file, this.bpmOverride());
  });

  /** Settings are stored per Spotify track + tab file combination. */
  readonly songKey = computed(() => {
    const track = this.spotify.track();
    const file = this.tab.fileName();
    return track && file ? songSettingsKey(track.id, file) : null;
  });

  readonly anchors = computed<Anchor[]>(() => {
    const timeline = this.tab.timeline();
    if (!timeline) {
      return [];
    }
    return buildAnchors(
      timeline,
      { bpmOverride: this.bpmOverride(), startOffsetMs: this.startOffsetMs() },
      this.taps(),
    );
  });

  private loopTimer: ReturnType<typeof setInterval> | null = null;
  private lastPushed = Number.NaN;
  private userSeekUntil = 0;

  private readonly handler: alphaTab.synth.IExternalMediaHandler;

  constructor() {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const sync = this;
    this.handler = {
      get backingTrackDuration() {
        return sync.backingTrackDuration();
      },
      playbackRate: 1,
      masterVolume: 1,
      seekTo: (mediaMs: number) => sync.onAlphaTabSeek(mediaMs),
      play: () => void sync.spotify.resume(),
      pause: () => void sync.spotify.pause(),
    };

    // Load per-song settings whenever the Spotify track / tab combination changes.
    effect(() => {
      const key = this.songKey();
      untracked(() => this.loadSongSettings(key));
    });

    // Persist per-song settings.
    effect(() => {
      const key = this.songKey();
      const settings: SongSyncSettings = {
        bpmOverride: this.bpmOverride(),
        startOffsetMs: this.startOffsetMs(),
      };
      if (key) {
        localStorage.setItem(key, JSON.stringify(settings));
      }
    });

    effect(() => localStorage.setItem(LATENCY_KEY, String(this.latencyMs())));

    // Re-apply sync points whenever the mapping or the loaded tab changes.
    effect(() => {
      const anchors = this.anchors();
      if (anchors.length > 0) {
        untracked(() => this.applyAnchors(anchors));
      }
    });

    // Keep alphaTab's play state (cursor animation) in line with Spotify.
    effect(() => {
      const playing = this.spotify.playing();
      const ready = this.tab.timeline() !== null;
      untracked(() => {
        const api = this.tab.instance;
        if (!api || !ready) {
          return;
        }
        this.pushPosition(true);
        if (playing) {
          api.play();
        } else {
          api.pause();
        }
      });
    });

    inject(DestroyRef).onDestroy(() => this.stop());
  }

  /** Connects the alphaTab player to Spotify and starts the update loop. Call after AlphaTabService.init. */
  start(): void {
    const output = this.tab.externalOutput;
    if (!output) {
      console.warn('alphaTab external media output not available');
      return;
    }
    output.handler = this.handler;
    this.tab.onBeatMouseDown = () => (this.userSeekUntil = performance.now() + USER_SEEK_WINDOW_MS);
    this.stop();
    this.zone.runOutsideAngular(() => {
      this.loopTimer = setInterval(() => this.pushPosition(false), UPDATE_INTERVAL_MS);
    });
  }

  stop(): void {
    if (this.loopTimer) {
      clearInterval(this.loopTimer);
      this.loopTimer = null;
    }
  }

  setBpmOverride(bpm: number | null): void {
    this.bpmOverride.set(isValidBpm(bpm) ? bpm : null);
  }

  setStartOffset(ms: number): void {
    this.startOffsetMs.set(Number.isFinite(ms) ? Math.round(ms) : 0);
  }

  /** Sets bar 1 to the current (latency corrected) Spotify position. */
  setStartOffsetToCurrent(): void {
    this.setStartOffset(reportedToMedia(this.spotify.positionNow(), this.latencyMs()));
  }

  setLatency(ms: number): void {
    this.latencyMs.set(clampLatency(Math.round(ms)));
  }

  /** Current media position (what the cursor shows) in ms. */
  mediaPosition(): number {
    return reportedToMedia(this.spotify.positionNow(), this.latencyMs());
  }

  private loadSongSettings(key: string | null): void {
    let settings = DEFAULT_SONG_SETTINGS;
    if (key) {
      try {
        const raw = localStorage.getItem(key);
        if (raw) {
          settings = { ...DEFAULT_SONG_SETTINGS, ...(JSON.parse(raw) as Partial<SongSyncSettings>) };
        }
      } catch {
        // Corrupt entry: fall back to defaults.
      }
    }
    this.bpmOverride.set(isValidBpm(settings.bpmOverride) ? settings.bpmOverride : null);
    this.startOffsetMs.set(Number(settings.startOffsetMs) || 0);
  }

  private applyAnchors(anchors: Anchor[]): void {
    // updateSyncPoints() re-seeks alphaTab internally; that must not move Spotify.
    this.userSeekUntil = 0;
    this.tab.applySyncPoints(toFlatSyncPoints(anchors));
    this.pushPosition(true);
  }

  private backingTrackDuration(): number {
    const anchors = this.anchors();
    const tabEnd = anchors.length > 0 ? anchors[anchors.length - 1].mediaMs + 1 : 0;
    const spotify = this.spotify.durationMs() - this.latencyMs();
    return Math.max(tabEnd, spotify, 1);
  }

  private onAlphaTabSeek(mediaMs: number): void {
    // alphaTab also seeks internally (MIDI reload, sync point updates, finishing).
    // Only forward seeks that come from the user clicking a beat.
    if (performance.now() > this.userSeekUntil) {
      return;
    }
    this.userSeekUntil = 0;
    if (!this.spotify.track()) {
      return;
    }
    const target = mediaToReported(mediaMs, this.latencyMs());
    void this.spotify.seek(target);
    this.lastPushed = Number.NaN;
  }

  private pushPosition(force: boolean): void {
    const output = this.tab.externalOutput;
    const anchors = this.anchors();
    const timeline = this.tab.timeline();
    if (!output || !timeline || anchors.length === 0 || !this.spotify.track()) {
      return;
    }
    if (!force && !this.spotify.playing() && !Number.isNaN(this.lastPushed)) {
      // While paused only push when the position changed (e.g. after a seek).
      if (Math.abs(this.mediaPosition() - this.lastPushed) < 1) {
        return;
      }
    }
    // Keep the cursor on bar 1 during the intro and just before the end of the tab.
    const startLimit = scoreToMedia(anchors, 0);
    const endLimit = scoreToMedia(anchors, Math.max(0, timeline.scoreEndMs - END_GUARD_MS));
    const media = Math.max(startLimit, Math.min(this.mediaPosition(), endLimit));
    this.lastPushed = media;
    output.updatePosition(media);
  }
}
