import {
  DestroyRef,
  Injectable,
  NgZone,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { MediaPlayer } from '../models/media-player.model';
import { RecordingSource } from '../models/recording-source.enum';
import { MediaSourceService } from './media-source.service';
import { YouTubePlayerService } from './youtube-player.service';
import { SyncService } from './sync.service';
import {
  LoopRange,
  barPositionAtScore,
  barPositionAtTick,
  countInClicks,
  loopFromTicks,
  loopMediaRange,
  loopTicks,
  mediaToScore,
  normalizeLoop,
  findBar,
  scoreToMedia,
  tickToScoreMs,
} from '../utils/timing';
import { AlphaTabService } from './alphatab.service';
import { MetronomeService } from './metronome.service';
import { PlaybackMode } from '../models/playback-mode.enum';
import { TabPlayerMode } from '../models/tab-player-mode.enum';

export const MIN_SPEED = 0.25;
export const MAX_SPEED = 1.5;
/** Gap between seeking the recording back and the first count-in click, so playback has started. */
const COUNT_IN_LEAD_MS = 500;
/** How much playback before bar 1 "to start" leaves without a loop. */
const PREROLL_MS = 2_000;
/** Keep the cursor this far before the loop end so alphaTab doesn't reach the range end. */
const LOOP_END_GUARD_MS = 20;
const SETTINGS_KEY = 'pocket.practice';

interface PracticeSettings {
  speed: number;
  countIn: boolean;
  metronome: boolean;
  muteDrums: boolean;
}

const DEFAULT_SETTINGS: PracticeSettings = {
  speed: 0.75,
  countIn: false,
  metronome: false,
  muteDrums: false,
};

/**
 * One transport for all ways of playing a song:
 * - `spotify` / `youtube`: the real recording (see MediaSourceService); the cursor follows it
 *   (SyncService). YouTube can play slower or faster, Spotify can't.
 * - `synth`: alphaTab's own synthesizer plays the tab, at any speed.
 *
 * Also owns the practice features that work in all modes: looping bars and a one-bar count-in.
 */
@Injectable({ providedIn: 'root' })
export class PlaybackService {
  private readonly mediaSourceService = inject(MediaSourceService);
  private readonly youTubePlayerService = inject(YouTubePlayerService);
  private readonly alphaTabService = inject(AlphaTabService);
  private readonly syncService = inject(SyncService);
  private readonly metronomeService = inject(MetronomeService);
  private readonly ngZone = inject(NgZone);

  /** Starts with the last used recording source; the synth is never restored. */
  public readonly mode = signal<PlaybackMode>(
    this.mediaSourceService.source() === RecordingSource.YouTube
      ? PlaybackMode.YouTube
      : PlaybackMode.Spotify,
  );
  /** A recording (not the synth) plays and the cursor follows it. */
  public readonly externalMode = computed(() => this.mode() !== PlaybackMode.Synth);
  /** Synth and YouTube playback speed, 1 = original tempo. */
  public readonly speed = signal(DEFAULT_SETTINGS.speed);
  public readonly countIn = signal(DEFAULT_SETTINGS.countIn);
  /** Synth only: alphaTab's metronome during playback. */
  public readonly metronome = signal(DEFAULT_SETTINGS.metronome);
  /** Synth only: mute the drum track to play along with the rest of the band. */
  public readonly muteDrums = signal(DEFAULT_SETTINGS.muteDrums);
  /** Looped bars (positions in the timeline), or null. */
  public readonly loop = signal<LoopRange | null>(null);
  /** Recording modes: a count-in is clicking before playback reaches the bar. */
  public readonly countingIn = signal(false);

  public readonly playing = computed(() =>
    this.mode() === PlaybackMode.Synth
      ? this.alphaTabService.playerPlaying()
      : this.player().playing() || this.countingIn(),
  );
  public readonly canPlay = computed(() =>
    this.mode() === PlaybackMode.Synth
      ? this.alphaTabService.playerReady() && this.alphaTabService.timeline() !== null
      : this.player().ready() && this.player().track() !== null,
  );
  /** Tempo the synth plays at. */
  public readonly synthBpm = computed(() => {
    const bpm = this.alphaTabService.timeline()?.fileBpm;
    return bpm ? Math.round(bpm * this.speed()) : null;
  });
  /** 1-based bar numbers of the loop, for display. */
  public readonly loopBars = computed(() => {
    const loop = this.loop();
    const bars = this.alphaTabService.timeline()?.bars;
    if (!loop || !bars?.[loop.from] || !bars[loop.to]) {
      return null;
    }
    return { from: bars[loop.from].barIndex + 1, to: bars[loop.to].barIndex + 1 };
  });

  /** Tick to restore once the new player is ready after switching to the synth. */
  private pendingTick: number | null = null;
  private applyingRange = false;
  private countInTimer: ReturnType<typeof setTimeout> | null = null;

  public constructor() {
    this.loadSettings();
    void this.syncService.setPlaybackType(this.mode());
    effect(() => {
      const settings: PracticeSettings = {
        speed: this.speed(),
        countIn: this.countIn(),
        metronome: this.metronome(),
        muteDrums: this.muteDrums(),
      };
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    });

    // A new tab starts without a loop.
    effect(() => {
      this.alphaTabService.fileName();
      untracked(() => this.loop.set(null));
    });

    // Show the loop in alphaTab (selection highlight, synth looping) once its player is ready.
    effect(() => {
      const loop = this.loop();
      const timeline = this.alphaTabService.timeline();
      const ready = this.alphaTabService.playerReady();
      const mode = this.mode();
      untracked(() =>
        this.applyRange(loop, timeline !== null && (ready || mode !== PlaybackMode.Synth)),
      );
    });

    // Recording loops are handled by SyncService in media time.
    effect(() => {
      const loop = this.loop();
      const timeline = this.alphaTabService.timeline();
      const anchors = this.syncService.anchors();
      const range = loop && timeline ? loopMediaRange(timeline, anchors, loop) : null;
      const ticks = loop && timeline ? loopTicks(timeline, loop) : null;
      untracked(() =>
        this.syncService.loop.set(
          range && timeline && ticks
            ? {
                ...range,
                limitMs:
                  scoreToMedia(anchors, tickToScoreMs(timeline, ticks.endTick)) - LOOP_END_GUARD_MS,
              }
            : null,
        ),
      );
    });

    // Synth settings.
    effect(() => {
      const synth = this.mode() === PlaybackMode.Synth && this.alphaTabService.playerReady();
      const speed = this.speed();
      const countIn = this.countIn();
      const metronome = this.metronome();
      const muteDrums = this.muteDrums();
      const volume = this.player().volume();
      untracked(() => {
        const api = this.alphaTabService.instance;
        if (!synth || !api) {
          return;
        }
        api.playbackSpeed = speed;
        api.countInVolume = countIn ? 1 : 0;
        api.metronomeVolume = metronome ? 1 : 0;
        api.masterVolume = volume;
        this.muteDrumTrack(muteDrums);
      });
    });

    // YouTube plays at the practice speed.
    effect(() => {
      const youTube = this.mode() === PlaybackMode.YouTube;
      const speed = this.speed();
      untracked(() => {
        if (youTube) {
          this.youTubePlayerService.setRate(speed);
        }
      });
    });

    // Back where we were after switching to the synth.
    effect(() => {
      const ready = this.alphaTabService.playerReady();
      untracked(() => {
        const api = this.alphaTabService.instance;
        if (ready && api && this.mode() === PlaybackMode.Synth && this.pendingTick !== null) {
          api.tickPosition = this.pendingTick;
          this.pendingTick = null;
        }
      });
    });

    const offBeat = this.alphaTabService.onBeatMouseDown((barIndex) =>
      this.ngZone.run(() => this.onBeatMouseDown(barIndex)),
    );
    const offRange = this.alphaTabService.onPlaybackRangeChanged((range) =>
      this.onRangeChanged(range),
    );
    inject(DestroyRef).onDestroy(() => {
      offBeat();
      offRange();
      this.stopCountIn();
    });
  }

  /** Position shown in the transport, in ms of the current mode's clock. */
  public positionMs(): number {
    if (this.mode() === PlaybackMode.Synth) {
      return this.alphaTabService.instance?.timePosition ?? 0;
    }
    return this.player().positionNow();
  }

  public durationMs(): number {
    if (this.mode() === PlaybackMode.Synth) {
      return this.alphaTabService.instance?.endTime ?? 0;
    }
    return this.player().durationMs();
  }

  public togglePlay(): void {
    if (this.playing()) {
      this.pause();
    } else {
      this.play();
    }
  }

  public play(): void {
    if (!this.canPlay()) {
      return;
    }
    if (this.mode() === PlaybackMode.Synth) {
      this.alphaTabService.instance?.play();
      return;
    }
    const timeline = this.alphaTabService.timeline();
    const anchors = this.syncService.anchors();
    const loop = this.loop();
    if (!timeline || anchors.length === 0) {
      void this.player().resume();
      return;
    }
    let target = barPositionAtScore(
      timeline,
      mediaToScore(anchors, this.syncService.mediaPosition()),
    );
    const outsideLoop = loop !== null && (target < loop.from || target > loop.to);
    if (outsideLoop) {
      target = loop.from;
    }
    if (this.countIn()) {
      this.countInRecording(target);
    } else if (outsideLoop) {
      this.seekToBar(target);
      void this.player().resume();
    } else {
      void this.player().resume();
    }
  }

  public pause(): void {
    if (this.mode() === PlaybackMode.Synth) {
      this.alphaTabService.instance?.pause();
      return;
    }
    this.stopCountIn();
    void this.player().pause();
  }

  public seekBy(deltaMs: number): void {
    if (this.mode() === PlaybackMode.Synth) {
      const api = this.alphaTabService.instance;
      if (api) {
        api.timePosition = Math.max(0, api.timePosition + deltaMs);
      }
      return;
    }
    this.stopCountIn();
    // deltaMs is real time; the recording may play at another speed.
    void this.player().seek(this.player().positionNow() + deltaMs * this.player().rate());
  }

  /** Seeks to an absolute position in ms of the current mode's clock (see `positionMs`). */
  public seekTo(ms: number): void {
    const target = Math.max(0, ms);
    if (this.mode() === PlaybackMode.Synth) {
      const api = this.alphaTabService.instance;
      if (api) {
        api.timePosition = target;
      }
      return;
    }
    this.stopCountIn();
    void this.player().seek(target);
  }

  /** To the loop start, or just before bar 1. */
  public toStart(): void {
    const timeline = this.alphaTabService.timeline();
    const loop = this.loop();
    if (this.mode() === PlaybackMode.Synth) {
      const api = this.alphaTabService.instance;
      if (api) {
        api.tickPosition = (loop && timeline ? loopTicks(timeline, loop)?.startTick : 0) ?? 0;
      }
      return;
    }
    this.stopCountIn();
    if (loop) {
      this.seekToBar(loop.from);
      return;
    }
    void this.player().seek(
      this.syncService.toReported(this.syncService.startOffsetMs() - PREROLL_MS),
    );
  }

  public setVolume(volume: number): void {
    this.mediaSourceService.setVolume(volume);
  }

  public setSpeed(speed: number): void {
    if (Number.isFinite(speed)) {
      this.speed.set(Math.min(MAX_SPEED, Math.max(MIN_SPEED, Math.round(speed * 100) / 100)));
    }
  }

  public setMode(mode: PlaybackMode): void {
    const api = this.alphaTabService.instance;
    const hasTab = api !== null && this.alphaTabService.timeline() !== null;
    if (mode === this.mode()) {
      return;
    }
    if (mode === PlaybackMode.Synth) {
      if (!api || !hasTab) {
        return;
      }
      this.stopCountIn();
      void this.player().pause();
      void this.syncService.setPlaybackType(PlaybackMode.Synth);
      this.syncService.enabled.set(false);
      api.pause();
      this.pendingTick = api.tickPosition;
      this.mode.set(PlaybackMode.Synth);
      this.alphaTabService.setPlayerMode(TabPlayerMode.Synth);
      return;
    }
    const fromSynth = this.mode() === PlaybackMode.Synth;
    const tick = hasTab && api ? api.tickPosition : null;
    this.stopCountIn();
    void this.player().pause();
    api?.pause();
    this.mediaSourceService.source.set(
      mode === PlaybackMode.YouTube ? RecordingSource.YouTube : RecordingSource.Spotify,
    );
    this.mode.set(mode);
    if (fromSynth && api) {
      api.countInVolume = 0;
      api.metronomeVolume = 0;
      api.isLooping = false;
      this.muteDrumTrack(false);
      this.pendingTick = null;
      this.alphaTabService.setPlayerMode(TabPlayerMode.External);
      this.syncService.enabled.set(true);
      this.syncService.start();
    }
    // Each playback mode has its own sync settings; load them before mapping the cursor to it.
    void this.syncService.setPlaybackType(mode).then(() => {
      if (this.mode() !== mode) {
        return;
      }
      this.syncService.reapply();
      this.applyRange(this.loop(), true);
      const timeline = this.alphaTabService.timeline();
      const anchors = this.syncService.anchors();
      if (tick !== null && this.player().track() && timeline && anchors.length > 0) {
        const media = scoreToMedia(anchors, tickToScoreMs(timeline, tick));
        void this.player().seek(this.syncService.toReported(media));
      }
      this.syncService.refresh();
    });
  }

  /** Loops bars by their 1-based numbers; repeated bars use the occurrence nearest the cursor. */
  public loopBarNumbers(fromNumber: number, toNumber: number): void {
    const timeline = this.alphaTabService.timeline();
    if (!timeline || !Number.isInteger(fromNumber) || !Number.isInteger(toNumber)) {
      return;
    }
    const near = tickToScoreMs(timeline, this.alphaTabService.instance?.tickPosition ?? 0);
    const from = findBar(timeline, fromNumber - 1, near);
    const to = findBar(timeline, toNumber - 1, from ? from.startMs : near);
    if (!from || !to) {
      return;
    }
    this.loop.set(normalizeLoop(timeline, timeline.bars.indexOf(from), timeline.bars.indexOf(to)));
  }

  /** Loops the bar under the cursor. */
  public loopCurrentBar(): void {
    const timeline = this.alphaTabService.timeline();
    const position = this.currentBarPosition();
    if (timeline && position >= 0) {
      this.loop.set(normalizeLoop(timeline, position, position));
    }
  }

  public clearLoop(): void {
    this.loop.set(null);
    // Right away, so alphaTab doesn't clamp a seek that is about to happen to the old range.
    this.applyRange(null, true);
  }

  /** Position (in the timeline) of the bar under the cursor. */
  public currentBarPosition(): number {
    const timeline = this.alphaTabService.timeline();
    const api = this.alphaTabService.instance;
    return timeline && api ? barPositionAtTick(timeline, api.tickPosition) : -1;
  }

  private countInRecording(position: number): void {
    const player = this.player();
    const timeline = this.alphaTabService.timeline();
    const anchors = this.syncService.anchors();
    const clicks = timeline ? countInClicks(timeline, anchors, position) : [];
    if (clicks.length === 0) {
      void player.resume();
      return;
    }
    this.stopCountIn();
    // Clicks go through the same audio output as the recording, so they are scheduled on the
    // player's own (reported) clock: no latency correction. The clock runs at the player's speed.
    const rate = player.rate();
    const preroll = Math.round(clicks[0].mediaMs - COUNT_IN_LEAD_MS * rate);
    const startAt = performance.now();
    const virtual = () => preroll + (performance.now() - startAt) * rate;
    let started = false;
    let clicksDone = false;
    const start = () => {
      started = true;
      this.countInTimer = null;
      void player.resume();
      if (clicksDone) {
        this.countingIn.set(false);
      }
    };
    this.countingIn.set(true);
    void player.seek(Math.max(0, preroll));
    if (preroll >= 0) {
      start();
    } else {
      // The count-in starts before the recording does: click on a stopwatch until it reaches 0.
      this.countInTimer = setTimeout(() => this.ngZone.run(start), -preroll / rate);
    }
    this.metronomeService.schedule(
      clicks.map((c) => ({ atMs: c.mediaMs, accent: c.accent })),
      () => (started ? player.positionNow() : virtual()),
      () => player.volume(),
      () =>
        this.ngZone.run(() => {
          clicksDone = true;
          if (started) {
            this.countingIn.set(false);
          }
        }),
      () => player.rate(),
    );
  }

  private stopCountIn(): void {
    if (this.countInTimer) {
      clearTimeout(this.countInTimer);
      this.countInTimer = null;
    }
    if (this.countingIn()) {
      this.metronomeService.cancel();
      this.countingIn.set(false);
    }
  }

  private seekToBar(position: number): void {
    const bar = this.alphaTabService.timeline()?.bars[position];
    if (bar) {
      const media = scoreToMedia(this.syncService.anchors(), bar.startMs);
      void this.player().seek(this.syncService.toReported(media));
    }
  }

  private player(): MediaPlayer {
    return this.mediaSourceService.player();
  }

  private applyRange(loop: LoopRange | null, ready: boolean): void {
    const api = this.alphaTabService.instance;
    const timeline = this.alphaTabService.timeline();
    if (!api || !ready) {
      return;
    }
    const ticks = loop && timeline ? loopTicks(timeline, loop) : null;
    const current = api.playbackRange;
    const same =
      ticks === null
        ? current === null
        : current?.startTick === ticks.startTick && current?.endTick === ticks.endTick;
    api.isLooping = ticks !== null && this.mode() === PlaybackMode.Synth;
    if (same) {
      return;
    }
    this.applyingRange = true;
    try {
      api.playbackRange = ticks;
    } finally {
      this.applyingRange = false;
    }
  }

  /** A range dragged in the tab becomes a loop over the whole bars it touches. */
  private onRangeChanged(range: { startTick: number; endTick: number } | null): void {
    const timeline = this.alphaTabService.timeline();
    if (this.applyingRange || !timeline) {
      return;
    }
    const loop = range ? loopFromTicks(timeline, range.startTick, range.endTick) : null;
    const current = this.loop();
    if (loop?.from !== current?.from || loop?.to !== current?.to) {
      this.loop.set(loop);
    }
    // Snap alphaTab's beat-level selection to whole bars.
    this.applyRange(loop, true);
  }

  /** Pressing a beat outside the loop ends the loop. */
  private onBeatMouseDown(barIndex: number): void {
    const loop = this.loop();
    const bars = this.alphaTabService.timeline()?.bars;
    if (!loop || !bars) {
      return;
    }
    if (!bars.slice(loop.from, loop.to + 1).some((b) => b.barIndex === barIndex)) {
      this.clearLoop();
    }
  }

  private muteDrumTrack(mute: boolean): void {
    const api = this.alphaTabService.instance;
    const index = this.alphaTabService.selectedTrack();
    const track = index !== null ? api?.score?.tracks[index] : undefined;
    if (api && track) {
      api.changeTrackMute([track], mute);
    }
  }

  private loadSettings(): void {
    let settings = DEFAULT_SETTINGS;
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        settings = { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<PracticeSettings>) };
      }
    } catch {
      // Corrupt entry: defaults.
    }
    this.setSpeed(Number(settings.speed));
    this.countIn.set(settings.countIn === true);
    this.metronome.set(settings.metronome === true);
    this.muteDrums.set(settings.muteDrums === true);
  }
}
