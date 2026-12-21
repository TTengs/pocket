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
import type * as alphaTab from '@coderline/alphatab';
import { SpotifyPlayerService } from '../spotify/spotify-player.service';
import { AlphaTabService } from '../tab/alphatab.service';
import {
  Anchor,
  BarSyncPoint,
  BarTime,
  MediaRange,
  SongSyncSettings,
  TapPoint,
  TapState,
  assignTap,
  buildAnchors,
  clampLatency,
  effectiveBpm,
  findBar,
  isValidBpm,
  mediaToReported,
  mediaToScore,
  nearestBar,
  sanitizeSyncPoints,
  segmentBpm,
  syncPointsToTaps,
  upsertSyncPoint,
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
/** Jump back to the loop start this long before the loop end (one update interval of slack). */
const LOOP_WRAP_LEAD_MS = 20;
/** Ignore further loop wraps this long after one, until Spotify reports the new position. */
const LOOP_WRAP_COOLDOWN_MS = 500;

/** A loop in media time; `limitMs` is the latest position pushed to alphaTab inside the loop. */
export interface MediaLoop extends MediaRange {
  limitMs: number;
}

const DEFAULT_SONG_SETTINGS: SongSyncSettings = {
  bpmOverride: null,
  startOffsetMs: 0,
  syncPoints: [],
};

/** A bar sync point as shown in the UI. */
export interface SyncPointRow {
  point: BarSyncPoint;
  /** 1-based bar number. */
  barNumber: number;
  /** Whether the bar is played more than once (repeats), so the occurrence matters. */
  repeated: boolean;
  /** Tempo of the recording between the previous anchor and this one. */
  bpmBefore: number | null;
  /** Whether the point is used; points for bars missing from the tab are ignored. */
  active: boolean;
}

/** What the last downbeat tap did, shown in the UI. */
export interface TapFeedback {
  bar: BarTime;
  /** Tempo measured since the previous tap, or null for the first tap of a run. */
  bpm: number | null;
  /** Taps in the current run. */
  count: number;
}

interface TapUndo {
  syncPoints: BarSyncPoint[];
  startOffsetMs: number;
  state: TapState | null;
  feedback: TapFeedback | null;
}

const MAX_TAP_UNDO = 100;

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
  /** Bars pinned to a point in the recording (per song), for recordings that drift from the tab. */
  readonly syncPoints = signal<BarSyncPoint[]>([]);
  /** Feedback about the last downbeat tap of the current tap-along run. */
  readonly lastTap = signal<TapFeedback | null>(null);
  readonly canUndoTap = signal(false);
  readonly taps = computed<TapPoint[]>(() => {
    const timeline = this.tab.timeline();
    return timeline ? syncPointsToTaps(timeline, this.syncPoints()) : [];
  });
  /** The played bar nearest to the cursor; updated by the position loop. */
  readonly cursorBar = signal<BarTime | null>(null);
  /** Whether Spotify drives the cursor; off while alphaTab's own synth plays (slow practice). */
  readonly enabled = signal(true);
  /** Loop in media time; Spotify jumps back to its start when it reaches the end. */
  readonly loop = signal<MediaLoop | null>(null);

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

  readonly syncPointRows = computed<SyncPointRow[]>(() => {
    const timeline = this.tab.timeline();
    const anchors = this.anchors();
    const fileBpm = timeline?.fileBpm ?? 0;
    return this.syncPoints().map((point) => {
      const i = anchors.findIndex(
        (a, n) => n > 0 && a.barIndex === point.barIndex && a.barOccurrence === point.barOccurrence,
      );
      return {
        point,
        barNumber: point.barIndex + 1,
        repeated:
          point.barOccurrence > 0 ||
          (timeline?.bars.some((b) => b.barIndex === point.barIndex && b.barOccurrence > 0) ??
            false),
        bpmBefore: i > 0 ? segmentBpm(anchors[i - 1], anchors[i], fileBpm) : null,
        active: i > 0,
      };
    });
  });

  private loopTimer: ReturnType<typeof setInterval> | null = null;
  private lastPushed = Number.NaN;
  private userSeekUntil = 0;
  private loopWrapUntil = 0;
  private tapState: TapState | null = null;
  private offBeatMouseDown: (() => void) | null = null;
  private tapUndo: TapUndo[] = [];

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
      // Spotify is controlled by the app (see PlaybackService); alphaTab only follows it. alphaTab
      // calls these itself when it is told to play/pause or reaches the end of the tab.
      play: () => undefined,
      pause: () => undefined,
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
        syncPoints: this.syncPoints(),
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
      const enabled = this.enabled();
      untracked(() => {
        const api = this.tab.instance;
        if (!api || !ready || !enabled) {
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
    this.offBeatMouseDown ??= this.tab.onBeatMouseDown(
      () => (this.userSeekUntil = performance.now() + USER_SEEK_WINDOW_MS),
    );
    this.stop();
    this.lastPushed = Number.NaN;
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

  /**
   * Pins the start of a bar to the current position. Without a bar number the bar nearest to the
   * cursor is used; with one (1-based) the occurrence nearest to the cursor. Bar 1 sets the start
   * offset instead. Returns the pinned bar, or null when no tab/track is loaded.
   */
  addSyncPointAtCurrent(barNumber: number | null = null): BarTime | null {
    const timeline = this.tab.timeline();
    const anchors = this.anchors();
    if (!timeline || anchors.length === 0 || !this.spotify.track()) {
      return null;
    }
    const mediaMs = Math.round(this.mediaPosition());
    const scoreMs = mediaToScore(anchors, mediaMs);
    const bar =
      barNumber !== null && Number.isInteger(barNumber) && barNumber >= 1
        ? findBar(timeline, barNumber - 1, scoreMs)
        : nearestBar(timeline, scoreMs);
    if (!bar) {
      return null;
    }
    this.pinBar(bar, mediaMs);
    return bar;
  }

  /**
   * Tap-along: call on every downbeat while the song plays. Each tap pins the next bar (skipped
   * bars are recognised from the tempo); the first tap of a run pins the given (1-based) bar or the
   * bar nearest to the cursor. `at` is the `performance.now()` time of the tap, e.g. the event's
   * `timeStamp`. Returns the pinned bar, or null when the tap was ignored.
   */
  tap(at = performance.now(), barNumber: number | null = null): BarTime | null {
    const timeline = this.tab.timeline();
    const anchors = this.anchors();
    if (!timeline || anchors.length === 0 || !this.spotify.track() || !this.spotify.playing()) {
      return null;
    }
    const mediaMs = Math.round(reportedToMedia(this.spotify.positionNow(at), this.latencyMs()));
    let startPosition: number | null = null;
    if (barNumber !== null && Number.isInteger(barNumber) && barNumber >= 1) {
      const bar = findBar(timeline, barNumber - 1, mediaToScore(anchors, mediaMs));
      startPosition = bar ? timeline.bars.indexOf(bar) : null;
    }
    const state = assignTap(timeline, anchors, mediaMs, this.tapState, startPosition);
    if (!state) {
      return null;
    }
    const bar = timeline.bars[state.position];
    this.tapUndo.push({
      syncPoints: this.syncPoints(),
      startOffsetMs: this.startOffsetMs(),
      state: this.tapState,
      feedback: this.lastTap(),
    });
    if (this.tapUndo.length > MAX_TAP_UNDO) {
      this.tapUndo.shift();
    }
    this.canUndoTap.set(true);
    const continued = state.ratio !== null;
    this.tapState = state;
    this.pinBar(bar, mediaMs);
    this.lastTap.set({
      bar,
      bpm: continued && timeline.fileBpm > 0 ? timeline.fileBpm / state.ratio! : null,
      count: continued ? (this.lastTap()?.count ?? 0) + 1 : 1,
    });
    return bar;
  }

  /** Reverts the last tap (its pin and the run's progress). */
  undoTap(): void {
    const undo = this.tapUndo.pop();
    if (!undo) {
      return;
    }
    this.syncPoints.set(undo.syncPoints);
    this.startOffsetMs.set(undo.startOffsetMs);
    this.tapState = undo.state;
    this.lastTap.set(undo.feedback);
    this.canUndoTap.set(this.tapUndo.length > 0);
  }

  /** Ends the current tap-along run; the next tap starts a new one. */
  resetTaps(): void {
    this.tapState = null;
    this.tapUndo = [];
    this.lastTap.set(null);
    this.canUndoTap.set(false);
  }

  /** Pins the start of a played bar to a media time; bar 1 sets the start offset instead. */
  private pinBar(bar: BarTime, mediaMs: number): void {
    if (bar.barIndex === 0 && bar.barOccurrence === 0) {
      this.setStartOffset(mediaMs);
      return;
    }
    const timeline = this.tab.timeline() ?? undefined;
    const point = { barIndex: bar.barIndex, barOccurrence: bar.barOccurrence, mediaMs };
    this.syncPoints.update((points) =>
      // The start offset is the implicit first point; drop the new one if it comes before it.
      mediaMs > this.startOffsetMs() ? upsertSyncPoint(points, point, timeline) : points,
    );
  }

  setSyncPointTime(point: BarSyncPoint, mediaMs: number): void {
    if (!Number.isFinite(mediaMs)) {
      return;
    }
    const timeline = this.tab.timeline() ?? undefined;
    this.syncPoints.update((points) =>
      upsertSyncPoint(points, { ...point, mediaMs: Math.round(mediaMs) }, timeline),
    );
  }

  removeSyncPoint(point: BarSyncPoint): void {
    this.syncPoints.update((points) =>
      points.filter(
        (p) => p.barIndex !== point.barIndex || p.barOccurrence !== point.barOccurrence,
      ),
    );
  }

  clearSyncPoints(): void {
    this.syncPoints.set([]);
    this.resetTaps();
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
          settings = {
            ...DEFAULT_SONG_SETTINGS,
            ...(JSON.parse(raw) as Partial<SongSyncSettings>),
          };
        }
      } catch {
        // Corrupt entry: fall back to defaults.
      }
    }
    this.bpmOverride.set(isValidBpm(settings.bpmOverride) ? settings.bpmOverride : null);
    this.startOffsetMs.set(Number(settings.startOffsetMs) || 0);
    this.syncPoints.set(sanitizeSyncPoints(settings.syncPoints));
    this.resetTaps();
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

  /** Re-applies the sync points, e.g. after alphaTab's player was swapped. */
  reapply(): void {
    const anchors = this.anchors();
    if (anchors.length > 0) {
      this.applyAnchors(anchors);
    }
  }

  /** Sends the cursor to its current place right away, e.g. after switching back to Spotify. */
  refresh(): void {
    this.pushPosition(true);
  }

  private pushPosition(force: boolean): void {
    const output = this.tab.externalOutput;
    const anchors = this.anchors();
    const timeline = this.tab.timeline();
    if (!this.enabled() || !output || !timeline || anchors.length === 0 || !this.spotify.track()) {
      return;
    }
    const loop = this.loop();
    if (loop && this.spotify.playing() && performance.now() > this.loopWrapUntil) {
      if (this.mediaPosition() >= loop.endMs - LOOP_WRAP_LEAD_MS) {
        this.loopWrapUntil = performance.now() + LOOP_WRAP_COOLDOWN_MS;
        void this.spotify.seek(mediaToReported(loop.startMs, this.latencyMs()));
      }
    }
    if (!force && !this.spotify.playing() && !Number.isNaN(this.lastPushed)) {
      // While paused only push when the position changed (e.g. after a seek).
      if (Math.abs(this.mediaPosition() - this.lastPushed) < 1) {
        return;
      }
    }
    // Keep the cursor on bar 1 during the intro and just before the end of the tab.
    const startLimit = scoreToMedia(anchors, 0);
    let endLimit = scoreToMedia(anchors, Math.max(0, timeline.scoreEndMs - END_GUARD_MS));
    let media = this.mediaPosition();
    if (loop) {
      // alphaTab must not reach the end of its playback range: it would stop and rewind.
      endLimit = Math.min(endLimit, loop.limitMs);
    }
    media = Math.max(startLimit, Math.min(media, endLimit));
    this.lastPushed = media;
    output.updatePosition(media);

    const bar = nearestBar(timeline, mediaToScore(anchors, media));
    const current = this.cursorBar();
    if (bar?.barIndex !== current?.barIndex || bar?.barOccurrence !== current?.barOccurrence) {
      this.cursorBar.set(bar);
    }
  }
}
