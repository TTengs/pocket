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
import { MediaPlayer } from '../models/media-player.model';
import { MediaSourceService } from './media-source.service';
import { PlaybackMode } from '../models/playback-mode.enum';
import {
  MediaLoop,
  SyncPointRow,
  TabTimingFile,
  TabTimingSettings,
  TapFeedback,
} from '../models/sync.model';
import {
  downloadTimingFile,
  getSavedTimingDirectory,
  saveTimingDirectory,
  writeTimingFile,
} from '../utils/timing-folder';
import { parseYouTubeId, youTubeVideoKey } from '../utils/youtube';
import { AlphaTabService } from './alphatab.service';
import { LibraryService } from './library.service';
import { YouTubePlayerService } from './youtube-player.service';
import {
  Anchor,
  BarSyncPoint,
  BarTime,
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
} from '../utils/timing';

/** Position updates pushed to alphaTab while playing. */
const UPDATE_INTERVAL_MS = 50;
/** Stop the cursor this far before the end of the tab so alphaTab doesn't "finish" and rewind. */
const END_GUARD_MS = 30;
/** A seek request from alphaTab is only honoured this long after the user pressed a beat. */
const USER_SEEK_WINDOW_MS = 1_500;
/** Jump back to the loop start this long before the loop end (one update interval of slack). */
const LOOP_WRAP_LEAD_MS = 20;
/** Ignore further loop wraps this long after one, until the player reports the new position. */
const LOOP_WRAP_COOLDOWN_MS = 500;

const DEFAULT_SONG_SETTINGS: SongSyncSettings = {
  bpmOverride: null,
  startOffsetMs: 0,
  syncPoints: [],
};

interface TapUndo {
  syncPoints: BarSyncPoint[];
  startOffsetMs: number;
  state: TapState | null;
  feedback: TapFeedback | null;
}

const MAX_TAP_UNDO = 100;

/**
 * Bridges the recording (Spotify or YouTube, see MediaSourceService) and the alphaTab cursor.
 *
 * - Implements alphaTab's `IExternalMediaHandler` on top of the active player, so clicking a
 *   beat seeks the recording and alphaTab never plays audio itself.
 * - Pushes the (interpolated, latency corrected) position into alphaTab every 50 ms, and keeps
 *   alphaTab's playback speed equal to the recording's speed.
 * - Owns the sync settings (BPM override, start offset, latency) and turns them into alphaTab
 *   sync points through the pure timing module.
 */
@Injectable({ providedIn: 'root' })
export class SyncService {
  private readonly mediaSourceService = inject(MediaSourceService);
  private readonly alphaTabService = inject(AlphaTabService);
  private readonly libraryService = inject(LibraryService);
  private readonly youTubePlayerService = inject(YouTubePlayerService);
  private readonly ngZone = inject(NgZone);

  /** The YouTube video saved in the tab's timing file, if any. */
  public readonly savedVideoId = signal<string | null>(null);

  /** Latency correction in ms (positive = cursor waits, e.g. for Bluetooth). */
  public readonly latencyMs = signal(0);
  /** Timing settings are kept per tab file and playback mode. */
  public readonly playbackType = signal<PlaybackMode>(PlaybackMode.Spotify);
  /** The current settings have been saved to the tab's timing file. */
  public readonly saved = signal(false);
  public readonly bpmOverride = signal<number | null>(null);
  public readonly startOffsetMs = signal(0);
  /** Bars pinned to a point in the recording (per song), for recordings that drift from the tab. */
  public readonly syncPoints = signal<BarSyncPoint[]>([]);
  /** Feedback about the last downbeat tap of the current tap-along run. */
  public readonly lastTap = signal<TapFeedback | null>(null);
  public readonly canUndoTap = signal(false);
  public readonly taps = computed<TapPoint[]>(() => {
    const timeline = this.alphaTabService.timeline();
    return timeline ? syncPointsToTaps(timeline, this.syncPoints()) : [];
  });
  /** The played bar nearest to the cursor; updated by the position loop. */
  public readonly cursorBar = signal<BarTime | null>(null);
  /** Whether the recording drives the cursor; off while alphaTab's own synth plays. */
  public readonly enabled = signal(true);
  /** Loop in media time; the recording jumps back to its start when it reaches the end. */
  public readonly loop = signal<MediaLoop | null>(null);

  public readonly fileBpm = computed(() => this.alphaTabService.timeline()?.fileBpm ?? null);
  public readonly effectiveBpm = computed(() => {
    const file = this.fileBpm();
    return file === null ? this.bpmOverride() : effectiveBpm(file, this.bpmOverride());
  });

  /** Settings are stored per tab file and playback mode. */
  public readonly songKey = computed(() => {
    const file = this.alphaTabService.fileName();
    return file ? `${file}.${this.playbackType()}` : null;
  });

  public readonly anchors = computed<Anchor[]>(() => {
    const timeline = this.alphaTabService.timeline();
    if (!timeline) {
      return [];
    }
    return buildAnchors(
      timeline,
      { bpmOverride: this.bpmOverride(), startOffsetMs: this.startOffsetMs() },
      this.taps(),
    );
  });

  public readonly syncPointRows = computed<SyncPointRow[]>(() => {
    const timeline = this.alphaTabService.timeline();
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
  private settingsLoad: { key: string | null; done: Promise<void> } | null = null;

  private readonly handler: alphaTab.synth.IExternalMediaHandler;

  public constructor() {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const sync = this;
    this.handler = {
      get backingTrackDuration() {
        return sync.backingTrackDuration();
      },
      playbackRate: 1,
      masterVolume: 1,
      seekTo: (mediaMs: number) => sync.onAlphaTabSeek(mediaMs),
      // The recording is controlled by the app (see PlaybackService); alphaTab only follows it. alphaTab
      // calls these itself when it is told to play/pause or reaches the end of the tab.
      play: () => undefined,
      pause: () => undefined,
    };

    // Load the tab's settings for the playback mode whenever the tab or the mode changes.
    effect(() => {
      const file = this.alphaTabService.fileName();
      // A tab of the same name may also be opened from the library, which has its own timing.
      this.alphaTabService.libraryTab();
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

    // alphaTab animates the cursor at its playback speed; match the recording's speed. Its media
    // time mapping divides by the same speed, so positions stay in media time.
    effect(() => {
      const rate = this.player().rate();
      const ready = this.alphaTabService.timeline() !== null;
      const enabled = this.enabled();
      untracked(() => {
        const api = this.alphaTabService.instance;
        if (!api || !ready || !enabled || api.playbackSpeed === rate) {
          return;
        }
        // Changing the speed re-seeks alphaTab internally; that must not move the recording.
        this.userSeekUntil = 0;
        api.playbackSpeed = rate;
        this.pushPosition(true);
      });
    });

    // Keep alphaTab's play state (cursor animation) in line with the recording.
    effect(() => {
      const playing = this.player().playing();
      const ready = this.alphaTabService.timeline() !== null;
      const enabled = this.enabled();
      untracked(() => {
        const api = this.alphaTabService.instance;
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

  /** Connects the alphaTab player to the recording and starts the update loop. Call after AlphaTabService.init. */
  public start(): void {
    const output = this.alphaTabService.externalOutput;
    if (!output) {
      console.warn('alphaTab external media output not available');
      return;
    }
    output.handler = this.handler;
    this.offBeatMouseDown ??= this.alphaTabService.onBeatMouseDown(
      () => (this.userSeekUntil = performance.now() + USER_SEEK_WINDOW_MS),
    );
    this.stop();
    this.lastPushed = Number.NaN;
    this.ngZone.runOutsideAngular(() => {
      this.loopTimer = setInterval(() => this.pushPosition(false), UPDATE_INTERVAL_MS);
    });
  }

  public stop(): void {
    if (this.loopTimer) {
      clearInterval(this.loopTimer);
      this.loopTimer = null;
    }
  }

  public setBpmOverride(bpm: number | null): void {
    this.bpmOverride.set(isValidBpm(bpm) ? bpm : null);
    this.saved.set(false);
  }

  public setStartOffset(ms: number): void {
    this.startOffsetMs.set(Number.isFinite(ms) ? Math.round(ms) : 0);
    this.saved.set(false);
  }

  /** Sets bar 1 to the current (latency corrected) position of the recording. */
  public setStartOffsetToCurrent(): void {
    this.setStartOffset(this.mediaPosition());
  }

  public setLatency(ms: number): void {
    this.latencyMs.set(clampLatency(Math.round(ms)));
    this.saved.set(false);
  }

  /** Switches to the settings of another playback mode; resolves once they are loaded. */
  public setPlaybackType(playbackType: PlaybackMode): Promise<void> {
    this.playbackType.set(playbackType);
    return this.loadTabSettings(this.alphaTabService.fileName(), playbackType);
  }

  public async saveTabSettings(): Promise<boolean> {
    const file = this.alphaTabService.fileName();
    if (!file) {
      return false;
    }
    const timingFile = await this.tryReadTabTimingFile(file);
    if (!timingFile) {
      return false;
    }
    const videoId = this.applyCurrentSettings(timingFile);
    if (!(await this.tryWriteTabTimingFile(file, timingFile))) {
      return false;
    }
    if (videoId) {
      this.savedVideoId.set(videoId);
    }
    this.saved.set(true);
    return true;
  }

  /**
   * The loaded tab's timing file with the current (maybe unsaved) settings of this playback mode,
   * for saving the tab to the library. Null when there's no timing at all or it can't be read.
   */
  public async currentTimingFile(): Promise<TabTimingFile | null> {
    const file = this.alphaTabService.fileName();
    const timingFile = file ? await this.tryReadTabTimingFile(file) : null;
    if (!timingFile) {
      return null;
    }
    const changed =
      this.syncPoints().length > 0 ||
      this.bpmOverride() !== null ||
      this.startOffsetMs() !== 0 ||
      this.latencyMs() !== 0;
    if (changed) {
      this.applyCurrentSettings(timingFile);
    }
    return Object.keys(timingFile).length > 0 ? timingFile : null;
  }

  /** Puts the current settings into the timing file; returns the YouTube video id it saved. */
  private applyCurrentSettings(timingFile: TabTimingFile): string | undefined {
    const playbackType = this.playbackType();
    const settings: TabTimingSettings = {
      bpmOverride: this.bpmOverride(),
      startOffsetMs: this.startOffsetMs(),
      syncPoints: this.syncPoints(),
      latencyMs: this.latencyMs(),
    };
    const videoId =
      playbackType === PlaybackMode.YouTube
        ? (this.youTubePlayerService.videoId() ?? timingFile.youtube?.videoId)
        : undefined;
    if (videoId) {
      settings.videoId = videoId;
    }
    timingFile[playbackType] = settings;
    return videoId;
  }

  /** Saves the loaded YouTube video to the tab's timing file, keeping the saved YouTube timing. */
  public async saveTabVideo(): Promise<boolean> {
    const file = this.alphaTabService.fileName();
    const videoId = this.youTubePlayerService.videoId();
    if (!file || !videoId) {
      return false;
    }
    const timingFile = await this.tryReadTabTimingFile(file);
    if (!timingFile) {
      return false;
    }
    timingFile.youtube = {
      ...DEFAULT_SONG_SETTINGS,
      latencyMs: 0,
      ...timingFile.youtube,
      videoId,
    };
    if (!(await this.tryWriteTabTimingFile(file, timingFile))) {
      return false;
    }
    this.savedVideoId.set(videoId);
    return true;
  }

  /**
   * Reads the timing file before changing it. Returns null when it can't be read (library errors
   * are shown by LibraryService), so other playback modes' timing isn't overwritten.
   */
  private async tryReadTabTimingFile(file: string): Promise<TabTimingFile | null> {
    try {
      return await this.readTabTimingFile(file);
    } catch (e) {
      this.libraryService.error.set(e instanceof Error ? e.message : String(e));
      return null;
    }
  }

  private async tryWriteTabTimingFile(file: string, timingFile: TabTimingFile): Promise<boolean> {
    try {
      await this.writeTabTimingFile(file, timingFile);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Writes a tab's timing file: to the library for library tabs, otherwise to the chosen folder
   * (asking for it the first time), or downloads it when the browser can't write files.
   */
  private async writeTabTimingFile(file: string, timingFile: TabTimingFile): Promise<void> {
    const json = `${JSON.stringify(timingFile, null, 2)}\n`;
    const libraryTab = this.alphaTabService.libraryTab();
    if (libraryTab !== null) {
      await this.libraryService.writeTiming(libraryTab, json);
      return;
    }
    const companionName = `${file}.json`;
    const directory = await getSavedTimingDirectory();
    if (directory) {
      const permission = await directory.requestPermission?.({ mode: 'readwrite' });
      if (permission === 'granted') {
        await writeTimingFile(directory, companionName, json);
        return;
      }
    }
    if (!window.showDirectoryPicker) {
      downloadTimingFile(companionName, json);
      return;
    }
    try {
      const picked = await window.showDirectoryPicker({ mode: 'readwrite' });
      await saveTimingDirectory(picked);
      await writeTimingFile(picked, companionName, json);
    } catch {
      downloadTimingFile(companionName, json);
    }
  }

  /**
   * Pins the start of a bar to the current position. Without a bar number the bar nearest to the
   * cursor is used; with one (1-based) the occurrence nearest to the cursor. Bar 1 sets the start
   * offset instead. Returns the pinned bar, or null when no tab/track is loaded.
   */
  public addSyncPointAtCurrent(barNumber: number | null = null): BarTime | null {
    const timeline = this.alphaTabService.timeline();
    const anchors = this.anchors();
    if (!timeline || anchors.length === 0 || !this.player().track()) {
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
  public tap(at = performance.now(), barNumber: number | null = null): BarTime | null {
    const timeline = this.alphaTabService.timeline();
    const anchors = this.anchors();
    if (!timeline || anchors.length === 0 || !this.player().track() || !this.player().playing()) {
      return null;
    }
    const mediaMs = Math.round(this.mediaPosition(at));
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
  public undoTap(): void {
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
  public resetTaps(): void {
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
    const timeline = this.alphaTabService.timeline() ?? undefined;
    const point = { barIndex: bar.barIndex, barOccurrence: bar.barOccurrence, mediaMs };
    this.syncPoints.update((points) =>
      // The start offset is the implicit first point; drop the new one if it comes before it.
      mediaMs > this.startOffsetMs() ? upsertSyncPoint(points, point, timeline) : points,
    );
    this.saved.set(false);
  }

  public setSyncPointTime(point: BarSyncPoint, mediaMs: number): void {
    if (!Number.isFinite(mediaMs)) {
      return;
    }
    const timeline = this.alphaTabService.timeline() ?? undefined;
    this.syncPoints.update((points) =>
      upsertSyncPoint(points, { ...point, mediaMs: Math.round(mediaMs) }, timeline),
    );
    this.saved.set(false);
  }

  public removeSyncPoint(point: BarSyncPoint): void {
    this.syncPoints.update((points) =>
      points.filter(
        (p) => p.barIndex !== point.barIndex || p.barOccurrence !== point.barOccurrence,
      ),
    );
    this.saved.set(false);
  }

  public clearSyncPoints(): void {
    this.syncPoints.set([]);
    this.resetTaps();
    this.saved.set(false);
  }

  /** Media position (what the cursor shows) in ms, at `performance.now()` time `at`. */
  public mediaPosition(at = performance.now()): number {
    const player = this.player();
    return reportedToMedia(player.positionNow(at), this.latencyMs(), player.rate());
  }

  private player(): MediaPlayer {
    return this.mediaSourceService.player();
  }

  /** The player position (no latency correction) that shows media time `mediaMs`. */
  public toReported(mediaMs: number): number {
    return mediaToReported(mediaMs, this.latencyMs(), this.player().rate());
  }

  /** Loads the settings of a tab and playback mode, unless they are already loaded or loading. */
  private loadTabSettings(file: string | null, playbackType: PlaybackMode): Promise<void> {
    const library = this.alphaTabService.libraryTab();
    const key = file ? `${library === null ? 'local' : 'library'}:${file}.${playbackType}` : null;
    if (this.settingsLoad?.key === key) {
      return this.settingsLoad.done;
    }
    this.savedVideoId.set(null);
    const done = this.readTabSettings(file, playbackType).then((settings) => {
      // A newer load replaced this one while the file was read.
      if (this.settingsLoad?.key !== key) {
        return;
      }
      this.bpmOverride.set(isValidBpm(settings.bpmOverride) ? settings.bpmOverride : null);
      this.startOffsetMs.set(Number(settings.startOffsetMs) || 0);
      this.syncPoints.set(sanitizeSyncPoints(settings.syncPoints));
      this.latencyMs.set(clampLatency(Number(settings.latencyMs) || 0));
      this.saved.set(false);
      this.resetTaps();
      if (playbackType === PlaybackMode.YouTube) {
        this.loadTabVideo(file, settings.videoId);
      }
    });
    this.settingsLoad = { key, done };
    return done;
  }

  /**
   * Cues the tab's video: the one last picked for the tab in this browser, else the one saved in
   * its timing file. Without either, the current video stays.
   */
  private loadTabVideo(file: string | null, saved: unknown): void {
    const savedId = typeof saved === 'string' ? parseYouTubeId(saved) : null;
    this.savedVideoId.set(savedId);
    const videoId = (file && localStorage.getItem(youTubeVideoKey(file))) || savedId;
    if (videoId && videoId !== this.youTubePlayerService.videoId()) {
      void this.youTubePlayerService.load(videoId);
    }
  }

  private async readTabSettings(
    file: string | null,
    playbackType: PlaybackMode,
  ): Promise<TabTimingSettings> {
    let settings: TabTimingSettings | undefined;
    if (file) {
      try {
        settings = (await this.readTabTimingFile(file))[playbackType];
      } catch (e) {
        this.libraryService.error.set(e instanceof Error ? e.message : String(e));
      }
    }
    return settings ?? { ...DEFAULT_SONG_SETTINGS, latencyMs: 0 };
  }

  /** Throws when a library tab's timing can't be read; local sources fall back to no timing. */
  private async readTabTimingFile(file: string): Promise<TabTimingFile> {
    const libraryTab = this.alphaTabService.libraryTab();
    if (libraryTab !== null) {
      return (await this.libraryService.readTiming(libraryTab)) ?? {};
    }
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
    // updateSyncPoints() re-seeks alphaTab internally; that must not move the recording.
    this.userSeekUntil = 0;
    this.alphaTabService.applySyncPoints(toFlatSyncPoints(anchors));
    this.pushPosition(true);
  }

  private backingTrackDuration(): number {
    const anchors = this.anchors();
    const tabEnd = anchors.length > 0 ? anchors[anchors.length - 1].mediaMs + 1 : 0;
    const player = this.player();
    const recording = player.durationMs() - this.latencyMs() * player.rate();
    return Math.max(tabEnd, recording, 1);
  }

  private onAlphaTabSeek(mediaMs: number): void {
    // alphaTab also seeks internally (MIDI reload, sync point updates, finishing).
    // Only forward seeks that come from the user clicking a beat.
    if (performance.now() > this.userSeekUntil) {
      return;
    }
    this.userSeekUntil = 0;
    if (!this.player().track()) {
      return;
    }
    void this.player().seek(this.toReported(mediaMs));
    this.lastPushed = Number.NaN;
  }

  /** Re-applies the sync points, e.g. after alphaTab's player was swapped. */
  public reapply(): void {
    const anchors = this.anchors();
    if (anchors.length > 0) {
      this.applyAnchors(anchors);
    }
  }

  /** Sends the cursor to its current place right away, e.g. after switching back to a recording. */
  public refresh(): void {
    this.pushPosition(true);
  }

  private pushPosition(force: boolean): void {
    const output = this.alphaTabService.externalOutput;
    const anchors = this.anchors();
    const timeline = this.alphaTabService.timeline();
    if (!this.enabled() || !output || !timeline || anchors.length === 0 || !this.player().track()) {
      return;
    }
    const loop = this.loop();
    const playing = this.player().playing();
    if (loop && playing && performance.now() > this.loopWrapUntil) {
      if (this.mediaPosition() >= loop.endMs - LOOP_WRAP_LEAD_MS) {
        this.loopWrapUntil = performance.now() + LOOP_WRAP_COOLDOWN_MS;
        void this.player().seek(this.toReported(loop.startMs));
      }
    }
    if (!force && !playing && !Number.isNaN(this.lastPushed)) {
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
