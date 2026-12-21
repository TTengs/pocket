import { Component, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AlphaTabService } from '../tab/alphatab.service';
import { SpotifyApiService, SpotifyTrack } from './spotify-api.service';
import { SpotifyPlayerService } from './spotify-player.service';

/** Searches Spotify tracks and plays the chosen one on the Pocket device. */
@Component({
  selector: 'app-track-search',
  imports: [FormsModule],
  template: `
    <form class="search" (ngSubmit)="search()">
      <input
        type="search"
        name="q"
        placeholder="Search Spotify…"
        [(ngModel)]="query"
        [disabled]="!player.deviceId()"
        autocomplete="off"
      />
      <button type="submit" [disabled]="!player.deviceId() || !query().trim() || busy()">
        Search
      </button>
    </form>
    @if (open() && (results().length || error())) {
      <div class="results" role="listbox">
        @if (error()) {
          <div class="error">{{ error() }}</div>
        }
        @for (track of results(); track track.id) {
          <button type="button" class="result" role="option" (click)="play(track)">
            @if (track.imageUrl) {
              <img [src]="track.imageUrl" alt="" width="40" height="40" />
            }
            <span class="meta">
              <span class="name">{{ track.name }}</span>
              <span class="artist">{{ track.artists }} · {{ track.album }}</span>
            </span>
          </button>
        }
        <button type="button" class="close" (click)="open.set(false)">Close</button>
      </div>
    }
  `,
  styleUrl: './track-search.scss',
})
export class TrackSearchComponent {
  private readonly api = inject(SpotifyApiService);
  protected readonly player = inject(SpotifyPlayerService);
  private readonly tab = inject(AlphaTabService);

  protected readonly query = signal('');
  protected readonly results = signal<SpotifyTrack[]>([]);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly open = signal(false);

  /** The tab file the last automatic search ran for, so each file is searched at most once. */
  private autoSearchedFor: string | null = null;

  constructor() {
    // When a tab with a known title is loaded, search Spotify for the song.
    effect(() => {
      const fileName = this.tab.fileName();
      const title = this.tab.songTitle() ?? '';
      const artist = this.tab.artist() ?? '';
      if (!this.player.deviceId() || !fileName || !title || this.autoSearchedFor === fileName) {
        return;
      }
      this.autoSearchedFor = fileName;
      untracked(() => {
        const current = this.player.track();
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
      this.results.set(await this.api.searchTracks(q));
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
    await this.player.playTrack(track);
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
