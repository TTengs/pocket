import { DecimalPipe } from '@angular/common';
import { Component, DestroyRef, computed, inject, output, signal } from '@angular/core';
import { PlaybackMode } from '../../../models/playback-mode.enum';
import { MediaSourceService } from '../../../services/media-source.service';
import { PlaybackService } from '../../../services/playback.service';
import { formatMs } from '../../../utils/format';

/**
 * The bottom transport bar: play controls, a seek bar, speed and loop chips and volume. Extra
 * controls (sync actions, the phone panel toggle) are projected at the end.
 */
@Component({
  selector: 'app-transport',
  imports: [DecimalPipe],
  templateUrl: './transport.component.html',
  styleUrl: './transport.component.scss',
  host: { role: 'toolbar', 'aria-label': 'Transport' },
})
export class TransportComponent {
  protected readonly playbackService = inject(PlaybackService);
  protected readonly mediaSourceService = inject(MediaSourceService);
  /** A speed or loop chip was clicked: show the practice settings. */
  public readonly openPractice = output<void>();

  protected readonly PlaybackMode = PlaybackMode;
  private readonly now = signal(performance.now());
  /** The seek bar value while it is being dragged, so the timer does not move it back. */
  private readonly scrubMs = signal<number | null>(null);

  protected readonly positionMs = computed(() => {
    this.now();
    return this.scrubMs() ?? this.playbackService.positionMs();
  });
  protected readonly durationMs = computed(() => {
    this.now();
    this.mediaSourceService.player().durationMs();
    return this.playbackService.durationMs();
  });
  protected readonly position = computed(() => formatMs(this.positionMs(), false));
  protected readonly duration = computed(() => formatMs(this.durationMs(), false));
  protected readonly volumePercent = computed(() =>
    Math.round(this.mediaSourceService.player().volume() * 100),
  );

  public constructor() {
    const timer = setInterval(() => this.now.set(performance.now()), 250);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected onScrub(value: string): void {
    this.scrubMs.set(Number(value));
  }

  protected onSeek(value: string): void {
    this.playbackService.seekTo(Number(value));
    this.scrubMs.set(null);
  }

  protected onVolume(value: string): void {
    this.playbackService.setVolume(Number(value) / 100);
  }
}
