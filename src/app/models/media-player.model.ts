import { Signal } from '@angular/core';

/** The recording loaded in a media player. */
export interface MediaTrack {
  /** Spotify track ID or YouTube video ID. */
  id: string;
  name: string;
  artists: string;
  imageUrl: string | null;
  durationMs: number;
}

/** A player for the recording the cursor follows (Spotify or YouTube). */
export interface MediaPlayer {
  readonly track: Signal<MediaTrack | null>;
  /** Whether the player can be controlled (connected / loaded). */
  readonly ready: Signal<boolean>;
  readonly playing: Signal<boolean>;
  readonly durationMs: Signal<number>;
  /** Volume 0..1. */
  readonly volume: Signal<number>;
  /** Playback rate, 1 = normal speed. */
  readonly rate: Signal<number>;
  readonly error: Signal<string | null>;
  /** Playback position in ms of the recording, extrapolated to `now` (a `performance.now()` time). */
  positionNow(now?: number): number;
  resume(): Promise<void>;
  pause(): Promise<void>;
  seek(positionMs: number): Promise<void>;
  setVolume(volume: number): Promise<void>;
}
