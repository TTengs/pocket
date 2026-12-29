import { Component, computed, inject } from '@angular/core';
import { PlaybackMode } from '../../../models/playback-mode.enum';
import { AlphaTabService } from '../../../services/alphatab.service';
import { MAX_SPEED, MIN_SPEED, PlaybackService } from '../../../services/playback.service';
import { SyncService } from '../../../services/sync.service';
import { YouTubePlayerService } from '../../../services/youtube-player.service';

/** Practice controls: playback source and speed, count-in and looping bars. */
@Component({
  selector: 'app-practice-panel',
  templateUrl: './practice-panel.component.html',
  styleUrls: ['../../../../styles/panel.scss', './practice-panel.component.scss'],
})
export class PracticePanelComponent {
  protected readonly playbackService = inject(PlaybackService);
  protected readonly alphaTabService = inject(AlphaTabService);
  private readonly syncService = inject(SyncService);
  private readonly youTubePlayerService = inject(YouTubePlayerService);

  protected readonly minSpeed = MIN_SPEED * 100;
  protected readonly maxSpeed = MAX_SPEED * 100;
  protected readonly speedPresets = [50, 75, 90, 100];
  protected readonly modes: { value: PlaybackMode; label: string; title: string }[] = [
    { value: PlaybackMode.Spotify, label: 'Spotify', title: 'Play the recording on Spotify' },
    {
      value: PlaybackMode.YouTube,
      label: 'YouTube',
      title: 'Play the recording from a YouTube video, at any speed',
    },
    { value: PlaybackMode.Synth, label: 'Synth', title: "Play the tab's own sounds, at any speed" },
  ];
  protected readonly PlaybackMode = PlaybackMode;
  protected readonly speedPercent = computed(() => Math.round(this.playbackService.speed() * 100));
  /** The speed YouTube actually plays at, when it differs from the requested speed. */
  protected readonly youTubeRatePercent = computed(() => {
    const rate = Math.round(this.youTubePlayerService.rate() * 100);
    return this.youTubePlayerService.ready() && rate !== this.speedPercent() ? rate : null;
  });
  protected readonly speedBpm = computed(() => {
    const bpm = this.syncService.effectiveBpm();
    return this.playbackService.mode() === PlaybackMode.Synth
      ? this.playbackService.synthBpm()
      : bpm
        ? Math.round(bpm * this.playbackService.speed())
        : null;
  });

  protected setMode(mode: PlaybackMode): void {
    this.playbackService.setMode(mode);
  }

  protected loopBars(from: string, to: string): void {
    const a = Number(from);
    const b = to === '' ? a : Number(to);
    this.playbackService.loopBarNumbers(a, b);
  }
}
