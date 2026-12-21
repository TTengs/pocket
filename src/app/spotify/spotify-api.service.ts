import { Injectable, inject } from '@angular/core';
import { SpotifyAuthService } from './spotify-auth.service';

const API = 'https://api.spotify.com/v1';

export interface SpotifyTrack {
  id: string;
  uri: string;
  name: string;
  artists: string;
  album: string;
  imageUrl: string | null;
  durationMs: number;
}

interface ApiTrack {
  id: string;
  uri: string;
  name: string;
  duration_ms: number;
  artists: { name: string }[];
  album: { name: string; images: { url: string; width: number }[] };
}

export function toSpotifyTrack(t: ApiTrack): SpotifyTrack {
  const images = [...(t.album.images ?? [])].sort((a, b) => a.width - b.width);
  return {
    id: t.id,
    uri: t.uri,
    name: t.name,
    artists: t.artists.map((a) => a.name).join(', '),
    album: t.album.name,
    imageUrl: (images.find((i) => i.width >= 64) ?? images.at(-1))?.url ?? null,
    durationMs: t.duration_ms,
  };
}

/** Thin wrapper around the Spotify Web API endpoints Pocket needs. */
@Injectable({ providedIn: 'root' })
export class SpotifyApiService {
  private readonly auth = inject(SpotifyAuthService);

  async searchTracks(query: string, limit = 10): Promise<SpotifyTrack[]> {
    const params = new URLSearchParams({ q: query, type: 'track', limit: String(limit) });
    const res = await this.request<{ tracks: { items: ApiTrack[] } }>('GET', `/search?${params}`);
    return res?.tracks.items.map(toSpotifyTrack) ?? [];
  }

  /** Moves playback to the given device (the Web Playback SDK player). */
  transferPlayback(deviceId: string, play = false): Promise<unknown> {
    return this.request('PUT', '/me/player', { device_ids: [deviceId], play });
  }

  /** Starts playing a track on the given device. */
  playTrack(deviceId: string, uri: string, positionMs = 0): Promise<unknown> {
    const params = new URLSearchParams({ device_id: deviceId });
    return this.request('PUT', `/me/player/play?${params}`, {
      uris: [uri],
      position_ms: Math.max(0, Math.round(positionMs)),
    });
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T | null> {
    const token = await this.auth.getAccessToken();
    if (!token) {
      throw new Error('Not logged in to Spotify');
    }
    const res = await fetch(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) {
      this.auth.logout();
      throw new Error('Spotify session expired, please log in again');
    }
    if (!res.ok) {
      let message = `${res.status}`;
      try {
        message = (await res.json())?.error?.message ?? message;
      } catch {
        // Non-JSON error body.
      }
      throw new Error(`Spotify API ${method} ${path.split('?')[0]} failed: ${message}`);
    }
    const text = await res.text();
    return text ? (JSON.parse(text) as T) : null;
  }
}
