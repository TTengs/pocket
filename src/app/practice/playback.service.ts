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
import { SpotifyPlayerService } from '../spotify/spotify-player.service';
import { SyncService } from '../sync/sync.service';
import {
  LoopRange,
  barPositionAtScore,
  barPositionAtTick,
  countInClicks,
  loopFromTicks,
  loopMediaRange,
  loopTicks,
  mediaToReported,
  mediaToScore,
  normalizeLoop,
  findBar,
  scoreToMedia,
  tickToScoreMs,
} from '../sync/timing';
import { AlphaTabService } from '../tab/alphatab.service';
import { MetronomeService } from './metronome.service';

export type PlaybackMode = 'spotify' | 'synth';

export const MIN_SPEED = 0.25;
export const MAX_SPEED = 1.5;
/** Gap between seeking Spotify back and the first count-in click, so playback has started. */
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
 * One transport for both ways of playing a song:
 * - `spotify`: the real recording on Spotify, the cursor follows it (SyncService).
 * - `synth`: alphaTab's own synthesizer plays the tab, which can be slowed down. Spotify can't
 *   change speed, so slow practice uses the synth.
 *
 * Also owns the practice features that work in both: looping bars and a one-bar count-in.
 */
@Injectable({ providedIn: 'root' })
export class PlaybackService {
  private readonly spotify = inject(SpotifyPlayerService);
  private readonly tab = inject(AlphaTabService);
  private readonly sync = inject(SyncService);
  private readonly metronomeClicks = inject(MetronomeService);
  private readonly zone = inject(NgZone);

  readonly mode = signal<PlaybackMode>('spotify');
  /** Synth playback speed, 1 = the tempo in the file. */
  readonly speed = signal(DEFAULT_SETTINGS.speed);
  readonly countIn = signal(DEFAULT_SETTINGS.countIn);
  /** Synth only: alphaTab's metronome during playback. */
  readonly metronome = signal(DEFAULT_SETTINGS.metronome);
  /** Synth only: mute the drum track to play along with the rest of the band. */
  readonly muteDrums = signal(DEFAULT_SETTINGS.muteDrums);
  /** Looped bars (positions in the timeline), or null. */
  readonly loop = signal<LoopRange | null>(null);
  /** Spotify mode: a count-in is clicking before playback reaches the bar. */
  readonly countingIn = signal(false);

  readonly playing = computed(() =>
    this.mode() === 'synth'
      ? this.tab.playerPlaying()
      : this.spotify.playing() || this.countingIn(),
  );
  readonly canPlay = computed(() =>
    this.mode() === 'synth'
      ? this.tab.playerReady() && this.tab.timeline() !== null
      : this.spotify.track() !== null,
  );
  /** Tempo the synth plays at. */
  readonly synthBpm = computed(() => {
    const bpm = this.tab.timeline()?.fileBpm;
    return bpm ? Math.round(bpm * this.speed()) : null;
  });
  /** 1-based bar numbers of the loop, for display. */
  readonly loopBars = computed(() => {
    const loop = this.loop();
    const bars = this.tab.timeline()?.bars;
    if (!loop || !bars?.[loop.from] || !bars[loop.to]) {
      return null;
    }
    return { from: bars[loop.from].barIndex + 1, to: bars[loop.to].barIndex + 1 };
  });

  /** Tick to restore once the new player is ready after switching to the synth. */
  private pendingTick: number | null = null;
  private applyingRange = false;
  private countInTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.loadSettings();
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
      this.tab.fileName();
      untracked(() => this.loop.set(null));
    });

    // Show the loop in alphaTab (selection highlight, synth looping) once its player is ready.
    effect(() => {
      const loop = this.loop();
      const timeline = this.tab.timeline();
      const ready = this.tab.playerReady();
      const mode = this.mode();
      untracked(() => this.applyRange(loop, timeline !== null && (ready || mode === 'spotify')));
    });

    // Spotify loops are handled by SyncService in media time.
    effect(() => {
      const loop = this.loop();
      const timeline = this.tab.timeline();
      const anchors = this.sync.anchors();
      const range = loop && timeline ? loopMediaRange(timeline, anchors, loop) : null;
      const ticks = loop && timeline ? loopTicks(timeline, loop) : null;
      untracked(() =>
        this.sync.loop.set(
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
      const synth = this.mode() === 'synth' && this.tab.playerReady();
      const speed = this.speed();
      const countIn = this.countIn();
      const metronome = this.metronome();
      const muteDrums = this.muteDrums();
      const volume = this.spotify.volume();
      untracked(() => {
        const api = this.tab.instance;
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

    // Back where we were after switching to the synth.
    effect(() => {
      const ready = this.tab.playerReady();
      untracked(() => {
        const api = this.tab.instance;
        if (ready && api && this.mode() === 'synth' && this.pendingTick !== null) {
          api.tickPosition = this.pendingTick;
          this.pendingTick = null;
        }
      });
    });

    const offBeat = this.tab.onBeatMouseDown((barIndex) =>
      this.zone.run(() => this.onBeatMouseDown(barIndex)),
    );
    const offRange = this.tab.onPlaybackRangeChanged((range) => this.onRangeChanged(range));
    inject(DestroyRef).onDestroy(() => {
      offBeat();
      offRange();
      this.stopCountIn();
    });
  }

  /** Position shown in the transport, in ms of the current mode's clock. */
  positionMs(): number {
    if (this.mode() === 'synth') {
      return this.tab.instance?.timePosition ?? 0;
    }
    return this.spotify.positionNow();
  }

  durationMs(): number {
    if (this.mode() === 'synth') {
      return this.tab.instance?.endTime ?? 0;
    }
    return this.spotify.durationMs();
  }

  togglePlay(): void {
    if (this.playing()) {
      this.pause();
    } else {
      this.play();
    }
  }

  play(): void {
    if (!this.canPlay()) {
      return;
    }
    if (this.mode() === 'synth') {
      this.tab.instance?.play();
      return;
    }
    const timeline = this.tab.timeline();
    const anchors = this.sync.anchors();
    const loop = this.loop();
    if (!timeline || anchors.length === 0) {
      void this.spotify.resume();
      return;
    }
    let target = barPositionAtScore(timeline, mediaToScore(anchors, this.sync.mediaPosition()));
    const outsideLoop = loop !== null && (target < loop.from || target > loop.to);
    if (outsideLoop) {
      target = loop.from;
    }
    if (this.countIn()) {
      this.countInSpotify(target);
    } else if (outsideLoop) {
      this.seekToBar(target);
      void this.spotify.resume();
    } else {
      void this.spotify.resume();
    }
  }

  pause(): void {
    if (this.mode() === 'synth') {
      this.tab.instance?.pause();
      return;
    }
    this.stopCountIn();
    void this.spotify.pause();
  }

  seekBy(deltaMs: number): void {
    if (this.mode() === 'synth') {
      const api = this.tab.instance;
      if (api) {
        api.timePosition = Math.max(0, api.timePosition + deltaMs);
      }
      return;
    }
    this.stopCountIn();
    void this.spotify.seek(this.spotify.positionNow() + deltaMs);
  }

  /** To the loop start, or just before bar 1. */
  toStart(): void {
    const timeline = this.tab.timeline();
    const loop = this.loop();
    if (this.mode() === 'synth') {
      const api = this.tab.instance;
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
    void this.spotify.seek(
      mediaToReported(this.sync.startOffsetMs() - PREROLL_MS, this.sync.latencyMs()),
    );
  }

  setVolume(volume: number): void {
    void this.spotify.setVolume(volume);
  }

  setSpeed(speed: number): void {
    if (Number.isFinite(speed)) {
      this.speed.set(Math.min(MAX_SPEED, Math.max(MIN_SPEED, Math.round(speed * 100) / 100)));
    }
  }

  setMode(mode: PlaybackMode): void {
    const api = this.tab.instance;
    if (mode === this.mode() || !api || !this.tab.timeline()) {
      return;
    }
    const tick = api.tickPosition;
    if (mode === 'synth') {
      this.stopCountIn();
      void this.spotify.pause();
      this.sync.setPlaybackType('synth');
      this.sync.enabled.set(false);
      api.pause();
      this.pendingTick = tick;
      this.mode.set('synth');
      this.tab.setPlayerMode('synth');
      return;
    }
    api.pause();
    api.playbackSpeed = 1;
    api.countInVolume = 0;
    api.metronomeVolume = 0;
    api.isLooping = false;
    this.muteDrumTrack(false);
    this.pendingTick = null;
    this.sync.setPlaybackType('spotify');
    this.mode.set('spotify');
    this.tab.setPlayerMode('external');
    this.sync.enabled.set(true);
    this.sync.start();
    this.sync.reapply();
    this.applyRange(this.loop(), true);
    const timeline = this.tab.timeline();
    const anchors = this.sync.anchors();
    if (this.spotify.track() && timeline && anchors.length > 0) {
      const media = scoreToMedia(anchors, tickToScoreMs(timeline, tick));
      void this.spotify.seek(mediaToReported(media, this.sync.latencyMs()));
    }
    this.sync.refresh();
  }

  /** Loops bars by their 1-based numbers; repeated bars use the occurrence nearest the cursor. */
  loopBarNumbers(fromNumber: number, toNumber: number): void {
    const timeline = this.tab.timeline();
    if (!timeline || !Number.isInteger(fromNumber) || !Number.isInteger(toNumber)) {
      return;
    }
    const near = tickToScoreMs(timeline, this.tab.instance?.tickPosition ?? 0);
    const from = findBar(timeline, fromNumber - 1, near);
    const to = findBar(timeline, toNumber - 1, from ? from.startMs : near);
    if (!from || !to) {
      return;
    }
    this.loop.set(normalizeLoop(timeline, timeline.bars.indexOf(from), timeline.bars.indexOf(to)));
  }

  /** Loops the bar under the cursor. */
  loopCurrentBar(): void {
    const timeline = this.tab.timeline();
    const position = this.currentBarPosition();
    if (timeline && position >= 0) {
      this.loop.set(normalizeLoop(timeline, position, position));
    }
  }

  clearLoop(): void {
    this.loop.set(null);
    // Right away, so alphaTab doesn't clamp a seek that is about to happen to the old range.
    this.applyRange(null, true);
  }

  /** Position (in the timeline) of the bar under the cursor. */
  currentBarPosition(): number {
    const timeline = this.tab.timeline();
    const api = this.tab.instance;
    return timeline && api ? barPositionAtTick(timeline, api.tickPosition) : -1;
  }

  private countInSpotify(position: number): void {
    const timeline = this.tab.timeline();
    const anchors = this.sync.anchors();
    const clicks = timeline ? countInClicks(timeline, anchors, position) : [];
    if (clicks.length === 0) {
      void this.spotify.resume();
      return;
    }
    this.stopCountIn();
    // Clicks go through the same audio output as Spotify, so they are scheduled on Spotify's
    // own (reported) clock: no latency correction.
    const preroll = Math.round(clicks[0].mediaMs - COUNT_IN_LEAD_MS);
    const startAt = performance.now();
    const virtual = () => preroll + (performance.now() - startAt);
    let started = false;
    let clicksDone = false;
    const start = () => {
      started = true;
      this.countInTimer = null;
      void this.spotify.resume();
      if (clicksDone) {
        this.countingIn.set(false);
      }
    };
    this.countingIn.set(true);
    void this.spotify.seek(Math.max(0, preroll));
    if (preroll >= 0) {
      start();
    } else {
      // The count-in starts before the recording does: click on a stopwatch until it reaches 0.
      this.countInTimer = setTimeout(() => this.zone.run(start), -preroll);
    }
    this.metronomeClicks.schedule(
      clicks.map((c) => ({ atMs: c.mediaMs, accent: c.accent })),
      () => (started ? this.spotify.positionNow() : virtual()),
      () => this.spotify.volume(),
      () =>
        this.zone.run(() => {
          clicksDone = true;
          if (started) {
            this.countingIn.set(false);
          }
        }),
    );
  }

  private stopCountIn(): void {
    if (this.countInTimer) {
      clearTimeout(this.countInTimer);
      this.countInTimer = null;
    }
    if (this.countingIn()) {
      this.metronomeClicks.cancel();
      this.countingIn.set(false);
    }
  }

  private seekToBar(position: number): void {
    const bar = this.tab.timeline()?.bars[position];
    if (bar) {
      const media = scoreToMedia(this.sync.anchors(), bar.startMs);
      void this.spotify.seek(mediaToReported(media, this.sync.latencyMs()));
    }
  }

  private applyRange(loop: LoopRange | null, ready: boolean): void {
    const api = this.tab.instance;
    const timeline = this.tab.timeline();
    if (!api || !ready) {
      return;
    }
    const ticks = loop && timeline ? loopTicks(timeline, loop) : null;
    const current = api.playbackRange;
    const same =
      ticks === null
        ? current === null
        : current?.startTick === ticks.startTick && current?.endTick === ticks.endTick;
    api.isLooping = ticks !== null && this.mode() === 'synth';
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
    const timeline = this.tab.timeline();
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
    const bars = this.tab.timeline()?.bars;
    if (!loop || !bars) {
      return;
    }
    if (!bars.slice(loop.from, loop.to + 1).some((b) => b.barIndex === barIndex)) {
      this.clearLoop();
    }
  }

  private muteDrumTrack(mute: boolean): void {
    const api = this.tab.instance;
    const index = this.tab.selectedTrack();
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
