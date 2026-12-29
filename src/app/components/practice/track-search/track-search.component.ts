import { Component, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { SpotifyTrack } from '../../../models/spotify-track.model';
import { AlphaTabService } from '../../../services/alphatab.service';
import { SpotifyApiService } from '../../../services/spotify-api.service';
import { SpotifyPlayerService } from '../../../services/spotify-player.service';

/** Searches Spotify tracks and plays the chosen one on the Pocket device. */
@Component({
  selector: 'app-track-search',
  imports: [FormsModule],
  templateUrl: './track-search.component.html',
  styleUrl: './track-search.component.scss',
})
export class TrackSearchComponent {
  private readonly spotifyApiService = inject(SpotifyApiService);
  protected readonly spotifyPlayerService = inject(SpotifyPlayerService);
  private readonly alphaTabService = inject(AlphaTabService);

  protected readonly query = signal('');
  protected readonly results = signal<SpotifyTrack[]>([]);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly open = signal(false);

  /** The tab file the last automatic search ran for, so each file is searched at most once. */
  private autoSearchedFor: string | null = null;

  public constructor() {
    // When a tab with a known title is loaded, search Spotify for the song.
    effect(() => {
      const fileName = this.alphaTabService.fileName();
      const title = this.alphaTabService.songTitle() ?? '';
      const artist = this.alphaTabService.artist() ?? '';
      if (
        !this.spotifyPlayerService.deviceId() ||
        !fileName ||
        !title ||
        this.autoSearchedFor === fileName
      ) {
        return;
      }
      this.autoSearchedFor = fileName;
      untracked(() => {
        const current = this.spotifyPlayerService.track();
        if (current && sameTitle(current.name, title)) {
          return;
        }
        this.query.set(`${title} ${artist}`.trim());
        void this.search();
      });
    });
  }

  protected async search(): Promise<void> {
    const q = this.query().trim();
    if (!q) {
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    this.open.set(true);
    try {
      this.results.set(await this.spotifyApiService.searchTracks(q));
      if (this.results().length === 0) {
        this.error.set('No tracks found.');
      }
    } catch (e) {
      this.results.set([]);
      this.error.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.busy.set(false);
    }
  }

  protected async play(track: SpotifyTrack): Promise<void> {
    this.open.set(false);
    await this.spotifyPlayerService.playTrack(track);
  }
}

/** Compares song titles loosely, ignoring case, punctuation and "- Remastered"-style suffixes. */
function sameTitle(a: string, b: string): boolean {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/\s+-\s+.*$|\(.*?\)|\[.*?\]/g, '')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  return norm(a) === norm(b);
}
