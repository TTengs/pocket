import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { MediaPlayer } from '../models/media-player.model';
import { RecordingSource } from '../models/recording-source.enum';
import { SpotifyPlayerService } from './spotify-player.service';
import { YouTubePlayerService } from './youtube-player.service';

const SOURCE_KEY = 'pocket.source';

function readSource(): RecordingSource {
  const raw = localStorage.getItem(SOURCE_KEY);
  return Object.values(RecordingSource).includes(raw as RecordingSource)
    ? (raw as RecordingSource)
    : RecordingSource.Spotify;
}

/** Selects the recording the cursor follows: Spotify or YouTube. */
@Injectable({ providedIn: 'root' })
export class MediaSourceService {
  private readonly spotifyPlayerService = inject(SpotifyPlayerService);
  private readonly youTubePlayerService = inject(YouTubePlayerService);

  /** The last chosen recording source, persisted. */
  public readonly source = signal<RecordingSource>(readSource());
  public readonly player = computed<MediaPlayer>(() =>
    this.source() === RecordingSource.YouTube
      ? this.youTubePlayerService
      : this.spotifyPlayerService,
  );

  public constructor() {
    effect(() => localStorage.setItem(SOURCE_KEY, this.source()));
  }

  /** Sets the volume of both players, so switching source keeps it. */
  public setVolume(volume: number): void {
    void this.spotifyPlayerService.setVolume(volume);
    void this.youTubePlayerService.setVolume(volume);
  }
}
