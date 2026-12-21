import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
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
      <button type="submit" [disabled]="!player.deviceId() || !query().trim() || busy()">Search</button>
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

  protected readonly query = signal('');
  protected readonly results = signal<SpotifyTrack[]>([]);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly open = signal(false);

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
