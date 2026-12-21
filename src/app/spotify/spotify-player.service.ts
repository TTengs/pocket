import { Injectable, OnDestroy, computed, inject, signal } from '@angular/core';
import { interpolatePosition } from '../sync/timing';
import { SpotifyApiService, SpotifyTrack } from './spotify-api.service';
import { SpotifyAuthService } from './spotify-auth.service';

const SDK_URL = 'https://sdk.scdn.co/spotify-player.js';
/** How often to ask the SDK for the authoritative position while playing. */
const POLL_INTERVAL_MS = 1_000;
const VOLUME_KEY = 'pocket.volume';
const DEFAULT_VOLUME = 0.8;

function readVolume(): number {
  const raw = localStorage.getItem(VOLUME_KEY);
  const v = raw === null ? Number.NaN : Number(raw);
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : DEFAULT_VOLUME;
}

export type PlayerStatus = 'idle' | 'connecting' | 'ready' | 'error';

let sdkPromise: Promise<void> | null = null;

function loadSdk(): Promise<void> {
  sdkPromise ??= new Promise<void>((resolve, reject) => {
    if (window.Spotify) {
      resolve();
      return;
    }
    window.onSpotifyWebPlaybackSDKReady = () => resolve();
    const script = document.createElement('script');
    script.src = SDK_URL;
    script.async = true;
    script.onerror = () => {
      sdkPromise = null;
      reject(new Error('Could not load the Spotify Web Playback SDK'));
    };
    document.body.appendChild(script);
  });
  return sdkPromise;
}

function fromSdkTrack(t: Spotify.Track): SpotifyTrack {
  return {
    id: t.id ?? t.uri.split(':').pop() ?? t.uri,
    uri: t.uri,
    name: t.name,
    artists: t.artists.map((a) => a.name).join(', '),
    album: t.album.name,
    imageUrl: t.album.images.at(-1)?.url ?? null,
    durationMs: t.duration_ms,
  };
}

/**
 * Owns the Spotify Web Playback SDK player ("Pocket" device in Spotify Connect)
 * and exposes its state as signals, including an interpolated playback position.
 */
@Injectable({ providedIn: 'root' })
export class SpotifyPlayerService implements OnDestroy {
  private readonly auth = inject(SpotifyAuthService);
  private readonly api = inject(SpotifyApiService);

  private player: Spotify.Player | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  readonly status = signal<PlayerStatus>('idle');
  readonly error = signal<string | null>(null);
  readonly deviceId = signal<string | null>(null);
  readonly track = signal<SpotifyTrack | null>(null);
  readonly paused = signal(true);
  readonly durationMs = signal(0);
  /** Player volume 0..1, persisted globally. */
  readonly volume = signal(readVolume());
  /** Last position reported by the SDK and the `performance.now()` time it was observed. */
  private readonly lastPosition = signal({ positionMs: 0, at: 0 });
  readonly playing = computed(() => !this.paused() && this.track() !== null);

  /** Playback position in ms, extrapolated from the last SDK update. */
  positionNow(now = performance.now()): number {
    const { positionMs, at } = this.lastPosition();
    return interpolatePosition(positionMs, at, now, !this.paused(), this.durationMs());
  }

  /** Must be called from a user gesture (click) so the browser allows audio playback. */
  async connect(): Promise<void> {
    if (this.player || this.status() === 'connecting') {
      return;
    }
    this.status.set('connecting');
    this.error.set(null);
    try {
      await loadSdk();
      const player = new window.Spotify.Player({
        name: 'Pocket',
        volume: this.volume(),
        getOAuthToken: (cb) => {
          this.auth.getAccessToken().then((token) => token && cb(token));
        },
      });
      this.player = player;
      player.addListener('ready', ({ device_id }) => {
        this.deviceId.set(device_id);
        this.status.set('ready');
        this.api.transferPlayback(device_id, false).catch((e) => this.fail(e));
      });
      player.addListener('not_ready', () => {
        this.deviceId.set(null);
        this.status.set('connecting');
      });
      player.addListener('player_state_changed', (state) => this.applyState(state));
      player.addListener('autoplay_failed', () =>
        this.error.set('The browser blocked autoplay. Press play again.'),
      );
      for (const type of [
        'initialization_error',
        'authentication_error',
        'account_error',
        'playback_error',
      ] as const) {
        player.addListener(type, ({ message }) => this.fail(new Error(`${type}: ${message}`)));
      }
      // Unlocks audio playback in browsers with strict autoplay rules; needs the click gesture.
      await player.activateElement();
      const ok = await player.connect();
      if (!ok) {
        throw new Error('Spotify player failed to connect');
      }
      this.pollTimer = setInterval(() => this.poll(), POLL_INTERVAL_MS);
    } catch (e) {
      this.player?.disconnect();
      this.player = null;
      this.fail(e);
    }
  }

  async playTrack(track: SpotifyTrack, positionMs = 0): Promise<void> {
    const deviceId = this.deviceId();
    if (!deviceId) {
      throw new Error('Spotify player is not ready yet');
    }
    this.track.set(track);
    this.durationMs.set(track.durationMs);
    this.setPosition(positionMs);
    await this.api.playTrack(deviceId, track.uri, positionMs).catch((e) => this.fail(e));
  }

  async resume(): Promise<void> {
    if (!this.player || !this.paused()) {
      return;
    }
    this.markPaused(false);
    await this.player.resume();
  }

  async pause(): Promise<void> {
    if (!this.player || this.paused()) {
      return;
    }
    this.markPaused(true);
    await this.player.pause();
  }

  togglePlay(): Promise<void> {
    return this.paused() ? this.resume() : this.pause();
  }

  async seek(positionMs: number): Promise<void> {
    if (!this.player) {
      return;
    }
    const ms = Math.max(0, Math.round(positionMs));
    this.setPosition(ms);
    await this.player.seek(ms);
  }

  async setVolume(volume: number): Promise<void> {
    const v = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : DEFAULT_VOLUME;
    this.volume.set(v);
    localStorage.setItem(VOLUME_KEY, String(v));
    await this.player?.setVolume(v);
  }

  disconnect(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.player?.disconnect();
    this.player = null;
    this.deviceId.set(null);
    this.status.set('idle');
  }

  ngOnDestroy(): void {
    this.disconnect();
  }

  private async poll(): Promise<void> {
    if (!this.player || this.paused()) {
      return;
    }
    this.applyState(await this.player.getCurrentState());
  }

  private applyState(state: Spotify.PlaybackState | null): void {
    if (!state) {
      return;
    }
    const current = state.track_window?.current_track;
    if (current && current.uri !== this.track()?.uri) {
      this.track.set(fromSdkTrack(current));
    }
    this.durationMs.set(state.duration);
    this.paused.set(state.paused);
    this.setPosition(state.position);
  }

  /** Changes the paused flag without losing the interpolated position. */
  private markPaused(paused: boolean): void {
    this.setPosition(this.positionNow());
    this.paused.set(paused);
  }

  private setPosition(positionMs: number): void {
    this.lastPosition.set({ positionMs, at: performance.now() });
  }

  private fail(e: unknown): void {
    const message = e instanceof Error ? e.message : String(e);
    console.error('[Spotify]', message);
    this.error.set(message);
    if (!this.player) {
      this.status.set('error');
    }
  }
}
