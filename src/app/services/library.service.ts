import { Injectable, computed, inject, signal } from '@angular/core';
import { TabTimingFile } from '../models/sync.model';
import { libraryUpload } from '../utils/library';
import { AlphaTabService } from './alphatab.service';

/** A tab stored on the Pocket server (see server/). */
export interface LibraryTab {
  name: string;
  size: number;
  updatedAt: string;
  hasTiming: boolean;
}

/**
 * - `off`: the server has no library password set, the library isn't used.
 * - `unavailable`: no Pocket server (static hosting, `ng serve` without it) or it can't be reached.
 * - `locked`: the library needs its password (see `unlock`).
 */
export type LibraryStatus = 'off' | 'checking' | 'locked' | 'ready' | 'unavailable';

interface Session {
  enabled: boolean;
  authenticated: boolean;
}

/**
 * The private tab library on the Pocket server. It is unlocked with the server's password, which
 * sets a session cookie. Without it the app works with local files only.
 */
@Injectable({ providedIn: 'root' })
export class LibraryService {
  private readonly alphaTabService = inject(AlphaTabService);

  public readonly status = signal<LibraryStatus>('checking');
  public readonly tabs = signal<LibraryTab[]>([]);
  public readonly busy = signal(false);
  public readonly error = signal<string | null>(null);
  /** Why the last unlock failed. */
  public readonly unlockError = signal<string | null>(null);
  public readonly ready = computed(() => this.status() === 'ready');

  public constructor() {
    void this.refresh();
  }

  /** Checks the session and reloads the list of tabs. */
  public async refresh(): Promise<void> {
    if (this.status() !== 'ready') {
      this.status.set('checking');
    }
    try {
      const response = await fetch('/api/session');
      // Without the server, static hosting answers /api/* with index.html.
      if (!response.ok || !isJson(response)) {
        this.lock('unavailable');
        return;
      }
      const session = (await response.json()) as Session;
      if (!session.enabled) {
        this.lock('off');
      } else if (!session.authenticated) {
        this.lock('locked');
      } else {
        const tabs = await fetch('/api/tabs');
        this.ok(tabs, 'load your library');
        this.tabs.set((await tabs.json()) as LibraryTab[]);
        this.status.set('ready');
      }
    } catch (e) {
      if (this.status() === 'checking') {
        this.lock('unavailable');
      } else {
        this.error.set(e instanceof Error ? e.message : String(e));
      }
    }
  }

  /** Logs in with the library password; returns whether it worked. */
  public async unlock(password: string): Promise<boolean> {
    this.busy.set(true);
    this.unlockError.set(null);
    try {
      const response = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      if (!response.ok) {
        this.unlockError.set(
          response.status === 401
            ? 'Wrong password.'
            : response.status === 429
              ? 'Too many attempts, try again in a minute.'
              : `Could not unlock the library (${response.status}).`,
        );
        return false;
      }
      await this.refresh();
      return this.ready();
    } catch {
      this.unlockError.set('Could not reach the server.');
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  /** Logs out on this device. */
  public async lockLibrary(): Promise<void> {
    await this.run(async () => {
      this.ok(await fetch('/api/logout', { method: 'POST' }), 'lock the library');
      this.lock('locked');
    });
  }

  /** Loads a library tab; its timing is then read from and saved to the library. */
  public async open(name: string): Promise<void> {
    await this.run(async () => {
      const response = this.ok(await fetch(tabUrl(name)), `load ${name}`);
      this.alphaTabService.loadBytes(new Uint8Array(await response.arrayBuffer()), name, name);
    });
  }

  /** The tab's timing file, or null when it has none. Throws when it can't be read. */
  public async readTiming(name: string): Promise<TabTimingFile | null> {
    const response = await fetch(`${tabUrl(name)}/timing`);
    if (response.status === 404) {
      return null;
    }
    return (await this.ok(response, `load timing of ${name}`).json()) as TabTimingFile;
  }

  public async writeTiming(name: string, json: string): Promise<void> {
    await this.run(async () => {
      const response = await fetch(`${tabUrl(name)}/timing`, {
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
          const response = await fetch(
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

  /**
   * Saves the loaded tab to the library as `name`, with its timing file if it has one, and
   * switches it to the library tab. Returns whether it worked.
   */
  public async saveTab(name: string, timing: TabTimingFile | null): Promise<boolean> {
    const bytes = this.alphaTabService.currentBytes();
    if (!bytes) {
      return false;
    }
    let saved = false;
    await this.run(async () => {
      try {
        const tab = await fetch(tabUrl(name), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: new Blob([bytes as BlobPart]),
        });
        this.ok(tab, `save ${name}`);
        if (timing) {
          const response = await fetch(`${tabUrl(name)}/timing`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: `${JSON.stringify(timing, null, 2)}\n`,
          });
          this.ok(response, `save timing of ${name}`);
        }
        this.alphaTabService.markLibraryTab(name);
        saved = true;
      } finally {
        await this.refresh();
      }
    });
    return saved;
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

  private ok(response: Response, what: string): Response {
    if (response.status === 401) {
      this.lock('locked');
      throw new Error('The library is locked; unlock it from the tab menu.');
    }
    if (!response.ok) {
      throw new Error(`Could not ${what} (${response.status})`);
    }
    return response;
  }

  private lock(status: LibraryStatus): void {
    this.status.set(status);
    this.tabs.set([]);
  }

  private markTiming(name: string): void {
    this.tabs.update((tabs) => tabs.map((t) => (t.name === name ? { ...t, hasTiming: true } : t)));
  }
}

function tabUrl(name: string): string {
  return `/api/tabs/${encodeURIComponent(name)}`;
}

function isJson(response: Response): boolean {
  return response.headers.get('Content-Type')?.includes('application/json') ?? false;
}
