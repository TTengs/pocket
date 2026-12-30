import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { TabTimingFile } from '../models/sync.model';
import { libraryUpload } from '../utils/library';
import { AlphaTabService } from './alphatab.service';
import { SpotifyAuthService } from './spotify-auth.service';

/** A tab stored on the Pocket server (see server/). */
export interface LibraryTab {
  name: string;
  size: number;
  updatedAt: string;
  hasTiming: boolean;
}

/**
 * - `off`: logged out, the library isn't used.
 * - `unavailable`: no Pocket server (static hosting, `ng serve` without it) or it can't be reached.
 * - `forbidden`: the Spotify account isn't on the server's allowlist.
 */
export type LibraryStatus = 'off' | 'checking' | 'ready' | 'forbidden' | 'unavailable';

/**
 * The private tab library on the Pocket server. Requests carry the Spotify access token; the
 * server only lets allowed Spotify users in. Without it the app works with local files only.
 */
@Injectable({ providedIn: 'root' })
export class LibraryService {
  private readonly spotifyAuthService = inject(SpotifyAuthService);
  private readonly alphaTabService = inject(AlphaTabService);

  public readonly status = signal<LibraryStatus>('off');
  public readonly tabs = signal<LibraryTab[]>([]);
  public readonly busy = signal(false);
  public readonly error = signal<string | null>(null);
  public readonly ready = computed(() => this.status() === 'ready');

  public constructor() {
    effect(() => {
      const loggedIn = this.spotifyAuthService.isLoggedIn();
      untracked(() => {
        if (loggedIn) {
          void this.refresh();
        } else {
          this.status.set('off');
          this.tabs.set([]);
        }
      });
    });
  }

  /** Checks access and reloads the list of tabs. */
  public async refresh(): Promise<void> {
    if (this.status() !== 'ready') {
      this.status.set('checking');
    }
    try {
      const response = await this.request('/api/tabs');
      // Without the server, static hosting answers /api/* with index.html.
      if (response.ok && response.headers.get('Content-Type')?.includes('application/json')) {
        this.tabs.set((await response.json()) as LibraryTab[]);
        this.status.set('ready');
      } else {
        this.tabs.set([]);
        this.status.set(response.status === 403 ? 'forbidden' : 'unavailable');
      }
    } catch {
      this.tabs.set([]);
      this.status.set('unavailable');
    }
  }

  /** Loads a library tab; its timing is then read from and saved to the library. */
  public async open(name: string): Promise<void> {
    await this.run(async () => {
      const response = await this.ok(await this.request(tabUrl(name)), `load ${name}`);
      this.alphaTabService.loadBytes(new Uint8Array(await response.arrayBuffer()), name, name);
    });
  }

  /** The tab's timing file, or null when it has none. Throws when it can't be read. */
  public async readTiming(name: string): Promise<TabTimingFile | null> {
    const response = await this.request(`${tabUrl(name)}/timing`);
    if (response.status === 404) {
      return null;
    }
    return (await this.ok(response, `load timing of ${name}`).json()) as TabTimingFile;
  }

  public async writeTiming(name: string, json: string): Promise<void> {
    await this.run(async () => {
      const response = await this.request(`${tabUrl(name)}/timing`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: json,
      });
      this.ok(response, `save timing of ${name}`);
      this.markTiming(name);
    }, true);
  }

  /**
   * Uploads Guitar Pro files and timing files (`<tab>.json`); see `libraryUpload` for the naming.
   * When a single tab was uploaded it is opened.
   */
  public async upload(files: readonly File[]): Promise<void> {
    const tabNames: string[] = [];
    await this.run(async () => {
      const skipped: string[] = [];
      try {
        for (const file of files) {
          const target = libraryUpload(file.name);
          if (!target) {
            skipped.push(file.name);
            continue;
          }
          const isTab = target.kind === 'tab';
          const response = await this.request(
            isTab ? tabUrl(target.name) : `${tabUrl(target.name)}/timing`,
            {
              method: 'PUT',
              headers: { 'Content-Type': isTab ? 'application/octet-stream' : 'application/json' },
              body: file,
            },
          );
          this.ok(response, `upload ${file.name}`);
          if (isTab) {
            tabNames.push(target.name);
          }
        }
      } finally {
        await this.refresh();
      }
      if (skipped.length) {
        throw new Error(`Skipped unsupported files: ${skipped.join(', ')}`);
      }
    });
    if (tabNames.length === 1) {
      await this.open(tabNames[0]);
    }
  }

  private async run(task: () => Promise<void>, rethrow = false): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await task();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
      if (rethrow) {
        throw e;
      }
    } finally {
      this.busy.set(false);
    }
  }

  private async request(url: string, init: RequestInit = {}): Promise<Response> {
    const token = await this.spotifyAuthService.getAccessToken();
    if (!token) {
      throw new Error('Log in with Spotify to use your library.');
    }
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    return fetch(url, { ...init, headers });
  }

  private ok(response: Response, what: string): Response {
    if (!response.ok) {
      throw new Error(`Could not ${what} (${response.status})`);
    }
    return response;
  }

  private markTiming(name: string): void {
    this.tabs.update((tabs) => tabs.map((t) => (t.name === name ? { ...t, hasTiming: true } : t)));
  }
}

function tabUrl(name: string): string {
  return `/api/tabs/${encodeURIComponent(name)}`;
}
