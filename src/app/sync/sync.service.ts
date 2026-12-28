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
  toFlatSyncPoints,
} from './timing';

/** Position updates pushed to alphaTab while playing. */
const UPDATE_INTERVAL_MS = 50;
/** Stop the cursor this far before the end of the tab so alphaTab doesn't "finish" and rewind. */
const END_GUARD_MS = 30;
/** A seek request from alphaTab is only honoured this long after the user pressed a beat. */
const USER_SEEK_WINDOW_MS = 1_500;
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

export type PlaybackType = 'spotify' | 'synth';

interface TabTimingSettings extends SongSyncSettings {
  latencyMs: number;
}

interface TabTimingFile {
  spotify?: TabTimingSettings;
  synth?: TabTimingSettings;
}

interface BrowserFileSystemHandle {
  kind: 'file' | 'directory';
  queryPermission?(options?: { mode?: 'read' | 'readwrite' }): Promise<PermissionState>;
  requestPermission?(options?: { mode?: 'read' | 'readwrite' }): Promise<PermissionState>;
}

interface BrowserDirectoryHandle extends BrowserFileSystemHandle {
  kind: 'directory';
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<BrowserDirectoryHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<BrowserFileHandle>;
}

interface BrowserFileHandle extends BrowserFileSystemHandle {
  kind: 'file';
  getFile(): Promise<File>;
  createWritable(): Promise<{
    write(data: string | Blob): Promise<void>;
    close(): Promise<void>;
  }>;
}

declare global {
  interface Window {
    showDirectoryPicker?: (options?: {
      mode?: 'read' | 'readwrite';
      startIn?: 'desktop' | 'documents' | 'downloads' | 'public-samples';
    }) => Promise<BrowserDirectoryHandle>;
  }
}

const TIMING_FOLDER_DB = 'pocket-timing-folder';
const TIMING_FOLDER_STORE = 'handles';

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

  /** Latency correction in ms (positive = cursor waits, e.g. for Bluetooth). */
  readonly latencyMs = signal(0);
  readonly playbackType = signal<PlaybackType>('spotify');
  readonly saved = signal(false);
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

  /** Settings are stored per tab file and playback type. */
  readonly songKey = computed(() => {
    const file = this.tab.fileName();
    return file ? `${file}.${this.playbackType()}` : null;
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

    // Load per-tab settings whenever the tab or playback type changes.
    effect(() => {
      const file = this.tab.fileName();
      const playbackType = this.playbackType();
      untracked(() => this.loadTabSettings(file, playbackType));
    });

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
    this.saved.set(false);
  }

  setStartOffset(ms: number): void {
    this.startOffsetMs.set(Number.isFinite(ms) ? Math.round(ms) : 0);
    this.saved.set(false);
  }

  /** Sets bar 1 to the current (latency corrected) Spotify position. */
  setStartOffsetToCurrent(): void {
    this.setStartOffset(reportedToMedia(this.spotify.positionNow(), this.latencyMs()));
  }

  setLatency(ms: number): void {
    this.latencyMs.set(clampLatency(Math.round(ms)));
    this.saved.set(false);
  }

  setPlaybackType(playbackType: PlaybackType): void {
    if (playbackType === this.playbackType()) {
      return;
    }
    this.playbackType.set(playbackType);
  }

  async saveTabSettings(): Promise<boolean> {
    const file = this.tab.fileName();
    if (!file) {
      return false;
    }
    const settings: TabTimingSettings = {
      bpmOverride: this.bpmOverride(),
      startOffsetMs: this.startOffsetMs(),
      syncPoints: this.syncPoints(),
      latencyMs: this.latencyMs(),
    };
    const timingFile = await this.readTabTimingFile(file);
    timingFile[this.playbackType()] = settings;
    const json = `${JSON.stringify(timingFile, null, 2)}\n`;
    const companionName = `${file}.json`;
    const directory = await getSavedTimingDirectory();
    if (directory) {
      const permission = await directory.requestPermission?.({ mode: 'readwrite' });
      if (permission === 'granted') {
        const handle = await directory.getFileHandle(companionName, { create: true });
        const writable = await handle.createWritable();
        await writable.write(json);
        await writable.close();
        this.saved.set(true);
        return true;
      }
    }
    if (!window.showDirectoryPicker) {
      downloadTimingFile(companionName, json);
      this.saved.set(true);
      return true;
    }
    try {
      const picked = await window.showDirectoryPicker({ mode: 'readwrite' });
      await saveTimingDirectory(picked);
      const handle = await picked.getFileHandle(companionName, { create: true });
      const writable = await handle.createWritable();
      await writable.write(json);
      await writable.close();
      this.saved.set(true);
      return true;
    } catch {
      downloadTimingFile(companionName, json);
      this.saved.set(true);
      return true;
    }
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
    this.saved.set(false);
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
    this.saved.set(false);
  }

  setSyncPointTime(point: BarSyncPoint, mediaMs: number): void {
    if (!Number.isFinite(mediaMs)) {
      return;
    }
    const timeline = this.tab.timeline() ?? undefined;
    this.syncPoints.update((points) =>
      upsertSyncPoint(points, { ...point, mediaMs: Math.round(mediaMs) }, timeline),
    );
    this.saved.set(false);
  }

  removeSyncPoint(point: BarSyncPoint): void {
    this.syncPoints.update((points) =>
      points.filter(
        (p) => p.barIndex !== point.barIndex || p.barOccurrence !== point.barOccurrence,
      ),
    );
    this.saved.set(false);
  }

  clearSyncPoints(): void {
    this.syncPoints.set([]);
    this.resetTaps();
    this.saved.set(false);
  }

  /** Current media position (what the cursor shows) in ms. */
  mediaPosition(): number {
    return reportedToMedia(this.spotify.positionNow(), this.latencyMs());
  }

  private async loadTabSettings(file: string | null, playbackType: PlaybackType): Promise<void> {
    let settings: TabTimingSettings = {
      ...DEFAULT_SONG_SETTINGS,
      latencyMs: 0,
    };
    if (file) {
      const timingFile = await this.readTabTimingFile(file);
      settings = timingFile[playbackType] ?? settings;
    }
    this.bpmOverride.set(isValidBpm(settings.bpmOverride) ? settings.bpmOverride : null);
    this.startOffsetMs.set(Number(settings.startOffsetMs) || 0);
    this.syncPoints.set(sanitizeSyncPoints(settings.syncPoints));
    this.latencyMs.set(clampLatency(Number(settings.latencyMs) || 0));
    this.saved.set(false);
    this.resetTaps();
  }

  private async readTabTimingFile(file: string): Promise<TabTimingFile> {
    let timingFile: TabTimingFile = {};
    try {
      const response = await fetch(`/samples/${encodeURIComponent(`${file}.json`)}`);
      if (response.ok) {
        timingFile = (await response.json()) as TabTimingFile;
      }
    } catch {
      // Fall through to the selected local folder.
    }
    const directory = await getSavedTimingDirectory();
    if (directory) {
      const permission = await directory.queryPermission?.({ mode: 'read' });
      if (permission === 'granted') {
        try {
          const handle = await directory.getFileHandle(`${file}.json`);
          timingFile = JSON.parse(await (await handle.getFile()).text()) as TabTimingFile;
        } catch {
          // Public asset remains the fallback.
        }
      }
    }
    return timingFile;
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

async function getSavedTimingDirectory(): Promise<BrowserDirectoryHandle | null> {
  const db = await openTimingFolderDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(TIMING_FOLDER_STORE, 'readonly').objectStore(TIMING_FOLDER_STORE).get('directory');
    request.onerror = () => reject(request.error);
    request.onsuccess = () =>
      resolve((request.result as BrowserDirectoryHandle | undefined) ?? null);
  });
}

async function saveTimingDirectory(directory: BrowserDirectoryHandle): Promise<void> {
  const db = await openTimingFolderDb();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(TIMING_FOLDER_STORE, 'readwrite');
    transaction.objectStore(TIMING_FOLDER_STORE).put(directory, 'directory');
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}

function openTimingFolderDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(TIMING_FOLDER_DB, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(TIMING_FOLDER_STORE)) {
        db.createObjectStore(TIMING_FOLDER_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function downloadTimingFile(name: string, json: string): void {
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}
