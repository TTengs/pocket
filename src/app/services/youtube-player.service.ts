import { Injectable, NgZone, OnDestroy, computed, inject, signal } from '@angular/core';
import { MediaPlayer, MediaTrack } from '../models/media-player.model';
import { YouTubeState } from '../models/youtube-state.enum';
import { interpolatePosition, smoothPosition } from '../utils/timing';
import { clampVolume, readVolume, storeVolume } from '../utils/volume';
import { youTubeErrorMessage, youTubeThumbnailUrl } from '../utils/youtube';

declare global {
  interface Window {
    onYouTubeIframeAPIReady?: () => void;
  }
}

const API_URL = 'https://www.youtube.com/iframe_api';
/** How often the (cached, coarse) position of the embedded player is read. */
const POLL_INTERVAL_MS = 25;
/** Reports are ignored this long after a seek, while the player still reports the old position. */
const SEEK_GUARD_MS = 500;
const MIN_RATE = 0.25;
const MAX_RATE = 2;

let apiPromise: Promise<void> | null = null;

function loadApi(): Promise<void> {
  apiPromise ??= new Promise<void>((resolve, reject) => {
    if (typeof YT !== 'undefined' && YT.Player) {
      resolve();
      return;
    }
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      previous?.();
      resolve();
    };
    const script = document.createElement('script');
    script.src = API_URL;
    script.async = true;
    script.onerror = () => {
      apiPromise = null;
      reject(new Error('Could not load the YouTube player'));
    };
    document.body.appendChild(script);
  });
  return apiPromise;
}

/**
 * Owns the embedded YouTube IFrame player. The video plays in a host element provided by the UI
 * (see {@link attach}); the service keeps the video and position across re-attaches and exposes
 * the player as a {@link MediaPlayer}, including playback speed.
 */
@Injectable({ providedIn: 'root' })
export class YouTubePlayerService implements MediaPlayer, OnDestroy {
  private readonly ngZone = inject(NgZone);

  private player: YT.Player | null = null;
  private host: HTMLElement | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  /** Last known position and the `performance.now()` time it applied to. */
  private lastPosition = { positionMs: 0, at: 0 };
  private lastReportedMs = Number.NaN;
  private seekGuardUntil = 0;
  /** Requested speed; applied when the player is ready. */
  private requestedRate = 1;

  public readonly videoId = signal<string | null>(null);
  public readonly state = signal<YouTubeState>(YouTubeState.Unstarted);
  /** The IFrame player exists and has a video cued. */
  public readonly playerReady = signal(false);
  public readonly loading = signal(false);
  public readonly error = signal<string | null>(null);
  public readonly track = signal<MediaTrack | null>(null);
  public readonly durationMs = signal(0);
  public readonly volume = signal(readVolume());
  /** Speed the video actually plays at (YouTube may round the requested speed). */
  public readonly rate = signal(1);
  public readonly ready = computed(() => this.playerReady() && this.track() !== null);
  /** Buffering counts as playing: the user pressed play and the video continues by itself. */
  public readonly playing = computed(
    () => this.state() === YouTubeState.Playing || this.state() === YouTubeState.Buffering,
  );

  public positionNow(now = performance.now()): number {
    const { positionMs, at } = this.lastPosition;
    return interpolatePosition(
      positionMs,
      at,
      now,
      this.state() === YouTubeState.Playing,
      this.durationMs() || undefined,
      this.rate(),
    );
  }

  /** Creates the embedded player inside `container` (an empty element of at least 200×200 px). */
  public async attach(container: HTMLElement): Promise<void> {
    this.detach();
    this.host = document.createElement('div');
    container.appendChild(this.host);
    const host = this.host;
    const videoId = this.videoId();
    if (videoId) {
      await this.create(host, videoId, this.lastPosition.positionMs);
    }
  }

  /**
   * Destroys the embedded player, remembering the video and position for the next attach.
   * With `container`, only if the player is still in it (a new panel may have attached already).
   */
  public detach(container?: HTMLElement): void {
    if (container && this.host?.parentElement !== container) {
      return;
    }
    if (this.player) {
      this.setPosition(this.positionNow());
      this.state.set(YouTubeState.Paused);
    }
    this.stopPolling();
    this.player?.destroy();
    this.player = null;
    this.host?.remove();
    this.host = null;
    this.playerReady.set(false);
  }

  /** Loads (cues) a video; it starts when played. */
  public async load(videoId: string, startMs = 0): Promise<void> {
    if (videoId === this.videoId() && this.player) {
      return;
    }
    this.videoId.set(videoId);
    this.error.set(null);
    this.track.set({
      id: videoId,
      name: 'YouTube video',
      artists: '',
      imageUrl: youTubeThumbnailUrl(videoId),
      durationMs: 0,
    });
    this.durationMs.set(0);
    this.setPosition(startMs);
    this.state.set(YouTubeState.Unstarted);
    if (this.player && this.playerReady()) {
      this.player.cueVideoById({ videoId, startSeconds: startMs / 1000 });
    } else if (this.host) {
      await this.create(this.host, videoId, startMs);
    }
  }

  public async resume(): Promise<void> {
    if (!this.player || !this.playerReady()) {
      return;
    }
    this.player.playVideo();
  }

  public async pause(): Promise<void> {
    if (!this.player || !this.playerReady() || !this.playing()) {
      return;
    }
    this.setPosition(this.positionNow());
    this.state.set(YouTubeState.Paused);
    this.player.pauseVideo();
  }

  public async seek(positionMs: number): Promise<void> {
    const ms = Math.max(0, Math.round(positionMs));
    this.setPosition(ms);
    this.lastReportedMs = Number.NaN;
    if (!this.player || !this.playerReady()) {
      // Used as the start position once the player is created.
      return;
    }
    this.seekGuardUntil = performance.now() + SEEK_GUARD_MS;
    this.player.seekTo(ms / 1000, true);
  }

  public async setVolume(volume: number): Promise<void> {
    const v = clampVolume(volume);
    this.volume.set(v);
    storeVolume(v);
    if (this.player && this.playerReady()) {
      this.player.setVolume(Math.round(v * 100));
    }
  }

  /** Requests a playback speed; {@link rate} reports the speed YouTube actually uses. */
  public setRate(rate: number): void {
    this.requestedRate = Math.min(MAX_RATE, Math.max(MIN_RATE, rate));
    if (this.player && this.playerReady()) {
      this.player.setPlaybackRate(this.requestedRate);
      this.ngZone.run(() => this.readRate());
    }
  }

  public ngOnDestroy(): void {
    this.detach();
  }

  private async create(host: HTMLElement, videoId: string, startMs: number): Promise<void> {
    this.loading.set(true);
    try {
      await loadApi();
    } catch (e) {
      this.loading.set(false);
      this.error.set(e instanceof Error ? e.message : String(e));
      return;
    }
    if (host !== this.host) {
      // Detached or re-attached while the API was loading.
      return;
    }
    // The API replaces this element with its iframe; `host` stays ours to remove.
    const target = document.createElement('div');
    host.replaceChildren(target);
    this.player = new YT.Player(target, {
      width: '100%',
      height: '100%',
      videoId,
      playerVars: {
        playsinline: 1,
        rel: 0,
        start: Math.floor(startMs / 1000),
      },
      events: {
        onReady: () => this.ngZone.run(() => this.onReady(startMs)),
        onStateChange: (e) => this.ngZone.run(() => this.onStateChange(e.data)),
        onPlaybackRateChange: () => this.ngZone.run(() => this.readRate()),
        onError: (e) => this.ngZone.run(() => this.onError(e.data)),
      },
    });
  }

  private onReady(startMs: number): void {
    const player = this.player;
    if (!player) {
      return;
    }
    this.loading.set(false);
    this.playerReady.set(true);
    player.setVolume(Math.round(this.volume() * 100));
    player.setPlaybackRate(this.requestedRate);
    if (startMs > 0) {
      // `start` only has whole seconds.
      player.seekTo(startMs / 1000, true);
      player.pauseVideo();
    }
    this.readRate();
    this.readVideoData();
    this.ngZone.runOutsideAngular(() => {
      this.pollTimer = setInterval(() => this.poll(), POLL_INTERVAL_MS);
    });
  }

  private onStateChange(state: number): void {
    // Freeze or restart the extrapolation at the current position.
    this.setPosition(this.positionNow());
    this.state.set(state as YouTubeState);
    if (state === YouTubeState.Cued || state === YouTubeState.Playing) {
      this.readVideoData();
      this.error.set(null);
    }
    if (state === YouTubeState.Playing) {
      // The player's own speed menu may have changed the speed.
      this.readRate();
    }
  }

  private onError(code: number): void {
    this.loading.set(false);
    this.error.set(youTubeErrorMessage(code));
  }

  private readRate(): void {
    const rate = this.player?.getPlaybackRate();
    if (rate && rate !== this.rate()) {
      this.setPosition(this.positionNow());
      this.rate.set(rate);
    }
  }

  private readVideoData(): void {
    const player = this.player;
    const videoId = this.videoId();
    if (!player || !videoId) {
      return;
    }
    const data = player.getVideoData();
    const durationMs = Math.round((player.getDuration() || 0) * 1000);
    if (durationMs > 0) {
      this.durationMs.set(durationMs);
    }
    if (data?.title) {
      this.track.set({
        id: videoId,
        name: data.title,
        artists: data.author ?? '',
        imageUrl: youTubeThumbnailUrl(videoId),
        durationMs,
      });
    }
  }

  /** Blends the player's reported position into the extrapolated one (runs outside Angular). */
  private poll(): void {
    const player = this.player;
    if (!player || !this.playerReady()) {
      return;
    }
    const now = performance.now();
    if (now < this.seekGuardUntil) {
      return;
    }
    const reported = (player.getCurrentTime() || 0) * 1000;
    if (this.durationMs() === 0) {
      const duration = player.getDuration();
      if (duration > 0) {
        this.ngZone.run(() => this.durationMs.set(Math.round(duration * 1000)));
      }
    }
    if (this.state() !== YouTubeState.Playing) {
      if (Math.abs(reported - this.lastPosition.positionMs) > 1) {
        this.setPosition(reported);
      }
      return;
    }
    // The cached position only changes when the player reports; a new value is fresh.
    if (reported === this.lastReportedMs) {
      return;
    }
    this.lastReportedMs = reported;
    this.setPosition(smoothPosition(this.positionNow(now), reported), now);
  }

  private setPosition(positionMs: number, at = performance.now()): void {
    this.lastPosition = { positionMs, at };
  }

  private stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}
