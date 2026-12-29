import { Component, computed, inject } from '@angular/core';
import { PlaybackMode } from '../../../models/playback-mode.enum';
import { AlphaTabService } from '../../../services/alphatab.service';
import { MAX_SPEED, MIN_SPEED, PlaybackService } from '../../../services/playback.service';
import { SpotifyPlayerService } from '../../../services/spotify-player.service';

/** Practice controls: Spotify or slowed-down synth playback, count-in and looping bars. */
@Component({
  selector: 'app-practice-panel',
  templateUrl: './practice-panel.component.html',
  styleUrls: ['../../../../styles/panel.scss', './practice-panel.component.scss'],
})
export class PracticePanelComponent {
  protected readonly playbackService = inject(PlaybackService);
  protected readonly alphaTabService = inject(AlphaTabService);
  protected readonly spotifyPlayerService = inject(SpotifyPlayerService);

  protected readonly minSpeed = MIN_SPEED * 100;
  protected readonly maxSpeed = MAX_SPEED * 100;
  protected readonly speedPresets = [50, 75, 90, 100];
  protected readonly modes: { value: PlaybackMode; label: string; title: string }[] = [
    { value: PlaybackMode.Spotify, label: 'Spotify', title: 'Play the recording on Spotify' },
    {
      value: PlaybackMode.Synth,
      label: 'Synth (speed)',
      title: "Play the tab's own sounds, at any speed",
    },
  ];
  protected readonly PlaybackMode = PlaybackMode;
  protected readonly speedPercent = computed(() => Math.round(this.playbackService.speed() * 100));

  protected setMode(mode: PlaybackMode): void {
    this.playbackService.setMode(mode);
  }

  protected loopBars(from: string, to: string): void {
    const a = Number(from);
    const b = to === '' ? a : Number(to);
    this.playbackService.loopBarNumbers(a, b);
  }
}
