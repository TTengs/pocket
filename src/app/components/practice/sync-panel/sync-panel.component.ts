import { Component, computed, inject, signal } from '@angular/core';
import { PlaybackMode } from '../../../models/playback-mode.enum';
import { AlphaTabService } from '../../../services/alphatab.service';
import { MediaSourceService } from '../../../services/media-source.service';
import { SyncService } from '../../../services/sync.service';
import { formatMs } from '../../../utils/format';
import {
  BarSyncPoint,
  LATENCY_MAX_MS,
  LATENCY_MIN_MS,
  MAX_BPM,
  MIN_BPM,
} from '../../../utils/timing';

const PREROLL_MS = 2_000;

const PLAYBACK_LABELS: Record<PlaybackMode, string> = {
  [PlaybackMode.Spotify]: 'Spotify',
  [PlaybackMode.YouTube]: 'YouTube',
  [PlaybackMode.Synth]: 'Synth',
};

/** Controls for the timing model: BPM override, start offset, bar sync points and latency. */
@Component({
  selector: 'app-sync-panel',
  templateUrl: './sync-panel.component.html',
  styleUrls: ['../../../../styles/panel.scss', './sync-panel.component.scss'],
})
export class SyncPanelComponent {
  protected readonly syncService = inject(SyncService);
  protected readonly mediaSourceService = inject(MediaSourceService);
  protected readonly alphaTabService = inject(AlphaTabService);

  protected readonly minBpm = MIN_BPM;
  protected readonly maxBpm = MAX_BPM;
  protected readonly latencyMin = LATENCY_MIN_MS;
  protected readonly latencyMax = LATENCY_MAX_MS;
  protected readonly nudges = [-100, -10, 10, 100];

  protected readonly barInput = signal<number | null>(null);
  /** True briefly after a successful tap (also drives the footer's TAP button). */
  public readonly flash = signal(false);
  private flashTimer: ReturnType<typeof setTimeout> | undefined;
  protected readonly cursorBarNumber = computed(() => {
    const bar = this.syncService.cursorBar();
    return bar ? bar.barIndex + 1 : null;
  });
  protected readonly format = formatMs;

  protected readonly playbackLabel = computed(
    () => PLAYBACK_LABELS[this.syncService.playbackType()],
  );

  protected readonly tabEnd = computed(() => {
    const end = this.syncService.anchors().at(-1);
    return end ? formatMs(end.mediaMs) : '–';
  });

  protected async save(): Promise<void> {
    await this.syncService.saveTabSettings();
  }

  protected onBarInput(value: string): void {
    const n = Number(value);
    this.barInput.set(value.trim() !== '' && Number.isInteger(n) && n >= 1 ? n : null);
  }

  /** Also used by the footer's Pin button. */
  public pin(): void {
    if (this.syncService.addSyncPointAtCurrent(this.barInput())) {
      this.barInput.set(null);
    }
  }

  /** Taps react on pointer down: a click only fires on release, which is too late. */
  protected onTapPointer(event: PointerEvent): void {
    if (event.button === 0) {
      event.preventDefault();
      this.tapAt(event.timeStamp);
    }
  }

  /** Keyboard activation of the focused button (Enter); pointer clicks are handled on pointerdown. */
  protected onTapClick(event: MouseEvent): void {
    if (event.detail === 0) {
      this.tapAt(event.timeStamp);
    }
  }

  /** Called for the T shortcut as well. */
  public tapAt(timeStamp: number): void {
    if (this.syncService.tap(timeStamp, this.barInput())) {
      this.barInput.set(null);
      this.flash.set(true);
      clearTimeout(this.flashTimer);
      this.flashTimer = setTimeout(() => this.flash.set(false), 120);
    }
  }

  protected jumpTo(point: BarSyncPoint): void {
    void this.mediaSourceService
      .player()
      .seek(this.syncService.toReported(point.mediaMs - PREROLL_MS));
  }

  protected onBpm(value: string): void {
    const bpm = value.trim() === '' ? null : Number(value);
    this.syncService.setBpmOverride(bpm);
  }
}
