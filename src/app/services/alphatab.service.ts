import { Injectable, NgZone, OnDestroy, inject, signal } from '@angular/core';
import * as alphaTab from '@coderline/alphatab';
import { barTimesFromTicks, FlatSyncPointLike, ScoreTimeline } from '../utils/timing';
import { buildDrumKey, buildMarkings } from '../utils/drum-key';
import { DrumKeyEntry, MarkingEntry } from '../models/drum-key.model';
import { SampleTab, TrackInfo } from '../models/tab.model';
import { TabPlayerMode } from '../models/tab-player-mode.enum';

export const SOUNDFONT_URL = '/alphatab/soundfont/sonivox.sf2';

const ZOOM_KEY = 'pocket.zoom';
export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 2;

function loadZoom(): number {
  const zoom = Number(localStorage.getItem(ZOOM_KEY));
  return zoom >= MIN_ZOOM && zoom <= MAX_ZOOM ? zoom : 1;
}

/**
 * Wraps the alphaTab API: loading Guitar Pro files, choosing the rendered track and
 * applying sync points. Normally the player runs in `EnabledExternalMedia` mode, so alphaTab
 * never produces audio itself and the position is driven from outside (see SyncService). For
 * slowed-down practice it can switch to its own synthesizer (see PlaybackService).
 */
@Injectable({ providedIn: 'root' })
export class AlphaTabService implements OnDestroy {
  private readonly ngZone = inject(NgZone);
  private api: alphaTab.AlphaTabApi | null = null;
  private readonly apiListeners: (() => void)[] = [];
  /** Rendering scale: the tab view's size-based scale times the user's zoom. */
  private scale = 1;

  public readonly samples = signal<SampleTab[]>([]);
  public readonly ready = signal(false);
  public readonly loading = signal(false);
  public readonly error = signal<string | null>(null);
  public readonly fileName = signal<string | null>(null);
  /** The library name of the loaded tab, or null when it isn't from the library (LibraryService). */
  public readonly libraryTab = signal<string | null>(null);
  private bytes: Uint8Array | null = null;
  public readonly title = signal<string | null>(null);
  public readonly songTitle = signal<string | null>(null);
  public readonly artist = signal<string | null>(null);
  public readonly tracks = signal<TrackInfo[]>([]);
  public readonly selectedTrack = signal<number | null>(null);
  /** Facts about the loaded tab needed by the timing model; set once the MIDI is generated. */
  public readonly timeline = signal<ScoreTimeline | null>(null);
  /** The drum symbols used by the selected track (empty for non-percussion tracks). */
  public readonly drumKey = signal<DrumKeyEntry[]>([]);
  public readonly drumMarkings = signal<MarkingEntry[]>([]);

  public readonly playerMode = signal<TabPlayerMode>(TabPlayerMode.External);
  /** The current player is ready to play (synth: soundfont and MIDI loaded). */
  public readonly playerReady = signal(false);
  /** alphaTab's own player is playing (only meaningful in synth mode). */
  public readonly playerPlaying = signal(false);
  /** The user's zoom factor on top of the size-based scale (persisted). */
  public readonly zoom = signal(loadZoom());

  private readonly beatListeners = new Set<(barIndex: number) => void>();
  private readonly rangeListeners = new Set<(range: alphaTab.synth.PlaybackRange | null) => void>();

  public constructor() {
    void this.loadSamples();
  }

  public get instance(): alphaTab.AlphaTabApi | null {
    return this.api;
  }

  /** The external media output, used to push the playback position into alphaTab. */
  public get externalOutput(): alphaTab.synth.IExternalMediaSynthOutput | null {
    return (
      (this.api?.player?.output as alphaTab.synth.IExternalMediaSynthOutput | undefined) ?? null
    );
  }

  public init(element: HTMLElement, scrollElement: HTMLElement): void {
    this.destroyApi();
    this.api = this.ngZone.runOutsideAngular(
      () =>
        new alphaTab.AlphaTabApi(element, {
          core: {
            fontDirectory: '/alphatab/font/',
            useWorkers: true,
          },
          display: {
            layoutMode: alphaTab.LayoutMode.Page,
            scale: this.scale,
          },
          player: {
            playerMode: alphaTab.PlayerMode.EnabledExternalMedia,
            enableCursor: true,
            enableAnimatedBeatCursor: true,
            enableUserInteraction: true,
            enableSeekToClick: true,
            enablePlaybackRangeSelection: true,
            resetPlaybackRangeOnClick: false,
            scrollElement,
            scrollMode: alphaTab.ScrollMode.Continuous,
            // Keep some room above the followed system instead of pinning it to the top edge.
            scrollOffsetY: -48,
          },
        } as alphaTab.json.SettingsJson),
    );
    const api = this.api;
    this.listen(api.midiLoaded, () => this.ngZone.run(() => this.updateTimeline()));
    this.listen<alphaTab.model.Beat>(api.beatMouseDown, (beat) =>
      this.beatListeners.forEach((fn) => fn(beat.voice.bar.index)),
    );
    this.listen<alphaTab.synth.PlaybackRangeChangedEventArgs>(api.playbackRangeChanged, (e) =>
      this.ngZone.run(() => this.rangeListeners.forEach((fn) => fn(e.playbackRange))),
    );
    this.listen(api.playerReady, () => this.ngZone.run(() => this.playerReady.set(true)));
    this.listen<alphaTab.synth.PlayerStateChangedEventArgs>(api.playerStateChanged, (e) =>
      this.ngZone.run(() => this.playerPlaying.set(e.state === alphaTab.synth.PlayerState.Playing)),
    );
    this.listen(api.error, (e) => this.ngZone.run(() => this.error.set(e.message)));
    this.listen(api.renderStarted, () => this.ngZone.run(() => this.loading.set(true)));
    this.listen(api.renderFinished, () => this.ngZone.run(() => this.loading.set(false)));
    this.playerMode.set(TabPlayerMode.External);
    this.playerReady.set(false);
    this.playerPlaying.set(false);
    this.ready.set(true);
  }

  /** Called with the bar index when the user presses a beat, right before alphaTab seeks to it. */
  public onBeatMouseDown(fn: (barIndex: number) => void): () => void {
    this.beatListeners.add(fn);
    return () => this.beatListeners.delete(fn);
  }

  /** Called when the playback range changes, e.g. after the user drags over bars. */
  public onPlaybackRangeChanged(
    fn: (range: alphaTab.synth.PlaybackRange | null) => void,
  ): () => void {
    this.rangeListeners.add(fn);
    return () => this.rangeListeners.delete(fn);
  }

  /**
   * Swaps alphaTab's player. alphaTab destroys the old player and creates a new one, which
   * reloads the MIDI (and for the synth the soundfont); `playerReady` turns true when done.
   */
  public setPlayerMode(mode: TabPlayerMode): void {
    const api = this.api;
    if (!api || mode === this.playerMode()) {
      return;
    }
    this.playerReady.set(false);
    this.playerPlaying.set(false);
    this.playerMode.set(mode);
    const player = api.settings.player;
    if (mode === TabPlayerMode.Synth) {
      player.soundFont = SOUNDFONT_URL;
      player.playerMode = alphaTab.PlayerMode.EnabledSynthesizer;
    } else {
      player.playerMode = alphaTab.PlayerMode.EnabledExternalMedia;
    }
    api.updateSettings();
  }

  public setZoom(zoom: number): void {
    const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(zoom * 10) / 10));
    this.zoom.set(clamped);
    localStorage.setItem(ZOOM_KEY, String(clamped));
  }

  /** Re-renders the tab at another scale (1 = alphaTab's default size). */
  public setScale(scale: number): void {
    const rounded = Math.round(scale * 100) / 100;
    if (rounded === this.scale) {
      return;
    }
    this.scale = rounded;
    const api = this.api;
    if (!api) {
      return;
    }
    api.settings.display.scale = rounded;
    api.updateSettings();
    if (api.score) {
      api.render();
    }
  }

  public async loadUrl(url: string, name: string): Promise<void> {
    try {
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`Could not fetch ${url} (${res.status})`);
      }
      this.loadBytes(new Uint8Array(await res.arrayBuffer()), name);
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    }
  }

  public async loadFile(file: File): Promise<void> {
    this.loadBytes(new Uint8Array(await file.arrayBuffer()), file.name);
  }

  /** The file of the loaded tab, e.g. to save it to the library. */
  public currentBytes(): Uint8Array | null {
    return this.bytes;
  }

  /** The loaded tab was saved to the library as `name`; its timing now lives there. */
  public markLibraryTab(name: string): void {
    this.libraryTab.set(name);
    this.fileName.set(name);
  }

  public loadBytes(bytes: Uint8Array, name: string, libraryTab: string | null = null): void {
    const api = this.api;
    if (!api) {
      return;
    }
    this.error.set(null);
    try {
      const score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, api.settings);
      const tracks = score.tracks.map((t) => ({
        index: t.index,
        name: t.name || `Track ${t.index + 1}`,
        isPercussion: t.isPercussion,
      }));
      const drums = tracks.find((t) => t.isPercussion) ?? tracks[0];
      this.timeline.set(null);
      this.bytes = bytes;
      this.libraryTab.set(libraryTab);
      this.fileName.set(name);
      this.title.set([score.artist, score.title].filter(Boolean).join(' – ') || name);
      this.songTitle.set(score.title?.trim() || null);
      this.artist.set(score.artist?.trim() || null);
      this.tracks.set(tracks);
      this.selectedTrack.set(drums?.index ?? null);
      this.updateDrumKey(drums ? score.tracks[drums.index] : undefined);
      this.loading.set(true);
      api.renderScore(score, drums ? [drums.index] : undefined);
    } catch (e) {
      this.loading.set(false);
      this.error.set(`Could not load ${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  public selectTrack(index: number): void {
    const track = this.api?.score?.tracks[index];
    if (!track) {
      return;
    }
    this.selectedTrack.set(index);
    this.updateDrumKey(track);
    this.api!.renderTracks([track]);
  }

  /** Replaces all sync points of the score and lets the player pick them up. */
  public applySyncPoints(points: FlatSyncPointLike[]): void {
    const api = this.api;
    if (!api?.score) {
      return;
    }
    api.score.applyFlatSyncPoints(points);
    api.updateSyncPoints();
  }

  public ngOnDestroy(): void {
    this.destroyApi();
  }

  public destroyApi(): void {
    this.apiListeners.splice(0).forEach((off) => off());
    this.api?.destroy();
    this.api = null;
    this.ready.set(false);
    this.playerReady.set(false);
    this.playerPlaying.set(false);
  }

  private listen<T>(
    emitter: alphaTab.IEventEmitterOfT<T> | alphaTab.IEventEmitter,
    fn: (e: T) => void,
  ): void {
    this.apiListeners.push((emitter as alphaTab.IEventEmitterOfT<T>).on(fn));
  }

  private updateDrumKey(track: alphaTab.model.Track | undefined): void {
    const drums = track?.isPercussion ? track : undefined;
    this.drumKey.set(drums ? buildDrumKey(drums) : []);
    this.drumMarkings.set(drums ? buildMarkings(drums) : []);
  }

  private updateTimeline(): void {
    const score = this.api?.score;
    const bars = this.api?.tickCache?.masterBars ?? [];
    if (!score || bars.length === 0) {
      this.timeline.set(null);
      return;
    }
    // The last played bar may be a repeated bar; sync points address it by occurrence.
    const last = bars[bars.length - 1].masterBar;
    const occurrence = bars.filter((b) => b.masterBar === last).length - 1;
    const times = barTimesFromTicks(
      bars.map((b) => ({
        barIndex: b.masterBar.index,
        start: b.start,
        end: b.end,
        tempoChanges: b.tempoChanges,
        beats: b.masterBar.timeSignatureNumerator,
      })),
      score.tempo,
    );
    const timeline: ScoreTimeline = {
      fileBpm: score.tempo,
      // From the tempo map rather than the MIDI event: that one depends on the player mode,
      // the playback speed and sync points.
      scoreEndMs: times.at(-1)?.endMs ?? 0,
      end: { barIndex: last.index, barOccurrence: occurrence, barPosition: 1 },
      bars: times,
    };
    // The MIDI is reloaded when the player is swapped; keep the timeline if nothing changed.
    if (JSON.stringify(timeline) !== JSON.stringify(this.timeline())) {
      this.timeline.set(timeline);
    }
  }

  private async loadSamples(): Promise<void> {
    try {
      const response = await fetch('/manifest.json');
      if (!response.ok) {
        throw new Error(`Could not load sample manifest (${response.status})`);
      }
      this.samples.set((await response.json()) as SampleTab[]);
    } catch (error) {
      console.error(error);
    }
  }
}
