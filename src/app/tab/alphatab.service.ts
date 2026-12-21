import { Injectable, NgZone, OnDestroy, inject, signal } from '@angular/core';
import * as alphaTab from '@coderline/alphatab';
import { barTimesFromTicks, FlatSyncPointLike, ScoreTimeline } from '../sync/timing';

export interface TrackInfo {
  index: number;
  name: string;
  isPercussion: boolean;
}

export interface SampleTab {
  name: string;
  url: string;
}

/** The test files in the repo root, copied to /samples by angular.json. */
export const SAMPLE_TABS: SampleTab[] = [
  { name: 'creep.gp', url: '/samples/creep.gp' },
  { name: 'karma-police.gp', url: '/samples/karma-police.gp' },
];

/**
 * Wraps the alphaTab API: loading Guitar Pro files, choosing the rendered track and
 * applying sync points. The player runs in `EnabledExternalMedia` mode, so alphaTab never
 * produces audio itself; the position is driven from outside (see SyncService).
 */
@Injectable({ providedIn: 'root' })
export class AlphaTabService implements OnDestroy {
  private readonly zone = inject(NgZone);
  private api: alphaTab.AlphaTabApi | null = null;
  private readonly apiListeners: (() => void)[] = [];

  readonly ready = signal(false);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  readonly fileName = signal<string | null>(null);
  readonly title = signal<string | null>(null);
  readonly tracks = signal<TrackInfo[]>([]);
  readonly selectedTrack = signal<number | null>(null);
  /** Facts about the loaded tab needed by the timing model; set once the MIDI is generated. */
  readonly timeline = signal<ScoreTimeline | null>(null);

  /** Called when the user presses a beat, right before alphaTab seeks to it. */
  onBeatMouseDown: (() => void) | null = null;

  get instance(): alphaTab.AlphaTabApi | null {
    return this.api;
  }

  /** The external media output, used to push the playback position into alphaTab. */
  get externalOutput(): alphaTab.synth.IExternalMediaSynthOutput | null {
    return (
      (this.api?.player?.output as alphaTab.synth.IExternalMediaSynthOutput | undefined) ?? null
    );
  }

  init(element: HTMLElement, scrollElement: HTMLElement): void {
    this.destroyApi();
    this.api = this.zone.runOutsideAngular(
      () =>
        new alphaTab.AlphaTabApi(element, {
          core: {
            fontDirectory: '/alphatab/font/',
            useWorkers: true,
          },
          display: {
            layoutMode: alphaTab.LayoutMode.Page,
            scale: 1,
          },
          player: {
            playerMode: alphaTab.PlayerMode.EnabledExternalMedia,
            enableCursor: true,
            enableAnimatedBeatCursor: true,
            enableUserInteraction: true,
            enableSeekToClick: true,
            enablePlaybackRangeSelection: false,
            scrollElement,
            scrollMode: alphaTab.ScrollMode.Continuous,
          },
        } as alphaTab.json.SettingsJson),
    );
    const api = this.api;
    this.listen(api.midiLoaded, (e) => this.zone.run(() => this.updateTimeline(e)));
    this.listen(api.beatMouseDown, () => this.onBeatMouseDown?.());
    this.listen(api.error, (e) => this.zone.run(() => this.error.set(e.message)));
    this.listen(api.renderStarted, () => this.zone.run(() => this.loading.set(true)));
    this.listen(api.renderFinished, () => this.zone.run(() => this.loading.set(false)));
    this.ready.set(true);
  }

  async loadUrl(url: string, name: string): Promise<void> {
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

  async loadFile(file: File): Promise<void> {
    this.loadBytes(new Uint8Array(await file.arrayBuffer()), file.name);
  }

  loadBytes(bytes: Uint8Array, name: string): void {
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
      this.fileName.set(name);
      this.title.set([score.artist, score.title].filter(Boolean).join(' – ') || name);
      this.tracks.set(tracks);
      this.selectedTrack.set(drums?.index ?? null);
      this.loading.set(true);
      api.renderScore(score, drums ? [drums.index] : undefined);
    } catch (e) {
      this.loading.set(false);
      this.error.set(`Could not load ${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  selectTrack(index: number): void {
    const track = this.api?.score?.tracks[index];
    if (!track) {
      return;
    }
    this.selectedTrack.set(index);
    this.api!.renderTracks([track]);
  }

  /** Replaces all sync points of the score and lets the player pick them up. */
  applySyncPoints(points: FlatSyncPointLike[]): void {
    const api = this.api;
    if (!api?.score) {
      return;
    }
    api.score.applyFlatSyncPoints(points);
    api.updateSyncPoints();
  }

  ngOnDestroy(): void {
    this.destroyApi();
  }

  destroyApi(): void {
    this.apiListeners.splice(0).forEach((off) => off());
    this.api?.destroy();
    this.api = null;
    this.ready.set(false);
  }

  private listen<T>(
    emitter: alphaTab.IEventEmitterOfT<T> | alphaTab.IEventEmitter,
    fn: (e: T) => void,
  ): void {
    this.apiListeners.push((emitter as alphaTab.IEventEmitterOfT<T>).on(fn));
  }

  private updateTimeline(e: alphaTab.synth.PositionChangedEventArgs): void {
    const score = this.api?.score;
    const bars = this.api?.tickCache?.masterBars ?? [];
    if (!score || bars.length === 0) {
      this.timeline.set(null);
      return;
    }
    // The last played bar may be a repeated bar; sync points address it by occurrence.
    const last = bars[bars.length - 1].masterBar;
    const occurrence = bars.filter((b) => b.masterBar === last).length - 1;
    this.timeline.set({
      fileBpm: score.tempo,
      scoreEndMs: e.endTime,
      end: { barIndex: last.index, barOccurrence: occurrence, barPosition: 1 },
      bars: barTimesFromTicks(
        bars.map((b) => ({
          barIndex: b.masterBar.index,
          start: b.start,
          end: b.end,
          tempoChanges: b.tempoChanges,
        })),
        score.tempo,
      ),
    });
  }
}
