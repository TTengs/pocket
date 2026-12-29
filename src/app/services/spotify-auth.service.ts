import { Injectable, computed, signal } from '@angular/core';
import { environment } from '../../environments/environment';

interface StoredTokens {
  accessToken: string;
  refreshToken: string;
  /** Epoch ms when the access token expires. */
  expiresAt: number;
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}

const TOKEN_KEY = 'pocket.spotify.tokens';
const VERIFIER_KEY = 'pocket.spotify.pkce.verifier';
const STATE_KEY = 'pocket.spotify.pkce.state';
const AUTHORIZE_URL = 'https://accounts.spotify.com/authorize';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';
/** Refresh this long before the token actually expires. */
const EXPIRY_MARGIN_MS = 60_000;

function randomString(length: number): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

function base64Url(bytes: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

async function codeChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64Url(digest);
}

/** Spotify OAuth (Authorization Code with PKCE). Tokens live in localStorage. */
@Injectable({ providedIn: 'root' })
export class SpotifyAuthService {
  private readonly tokens = signal<StoredTokens | null>(this.readTokens());
  private refreshing: Promise<string | null> | null = null;

  public readonly isLoggedIn = computed(() => this.tokens() !== null);

  public async login(): Promise<void> {
    const verifier = randomString(64);
    const state = randomString(16);
    localStorage.setItem(VERIFIER_KEY, verifier);
    localStorage.setItem(STATE_KEY, state);
    const params = new URLSearchParams({
      client_id: environment.spotify.clientId,
      response_type: 'code',
      redirect_uri: environment.spotify.redirectUri,
      scope: environment.spotify.scopes.join(' '),
      code_challenge_method: 'S256',
      code_challenge: await codeChallenge(verifier),
      state,
    });
    window.location.assign(`${AUTHORIZE_URL}?${params}`);
  }

  /** Exchanges the authorization code from the callback URL for tokens. */
  public async handleCallback(code: string, state: string | null): Promise<void> {
    const verifier = localStorage.getItem(VERIFIER_KEY);
    const expectedState = localStorage.getItem(STATE_KEY);
    localStorage.removeItem(VERIFIER_KEY);
    localStorage.removeItem(STATE_KEY);
    if (!verifier) {
      throw new Error('Missing PKCE verifier. Start the login again.');
    }
    if (expectedState && state !== expectedState) {
      throw new Error('OAuth state mismatch. Start the login again.');
    }
    const response = await this.requestToken({
      grant_type: 'authorization_code',
      code,
      redirect_uri: environment.spotify.redirectUri,
      client_id: environment.spotify.clientId,
      code_verifier: verifier,
    });
    this.storeTokens(response, null);
  }

  /** Returns a valid access token, refreshing it if needed. Null when logged out. */
  public async getAccessToken(): Promise<string | null> {
    const tokens = this.tokens();
    if (!tokens) {
      return null;
    }
    if (Date.now() < tokens.expiresAt - EXPIRY_MARGIN_MS) {
      return tokens.accessToken;
    }
    this.refreshing ??= this.refresh(tokens.refreshToken).finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  public logout(): void {
    localStorage.removeItem(TOKEN_KEY);
    this.tokens.set(null);
  }

  private async refresh(refreshToken: string): Promise<string | null> {
    try {
      const response = await this.requestToken({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: environment.spotify.clientId,
      });
      return this.storeTokens(response, refreshToken).accessToken;
    } catch (e) {
      console.warn('Spotify token refresh failed, logging out', e);
      this.logout();
      return null;
    }
  }

  private async requestToken(body: Record<string, string>): Promise<TokenResponse> {
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body),
    });
    if (!res.ok) {
      throw new Error(`Spotify token request failed (${res.status}): ${await res.text()}`);
    }
    return res.json();
  }

  private storeTokens(response: TokenResponse, previousRefreshToken: string | null): StoredTokens {
    const tokens: StoredTokens = {
      accessToken: response.access_token,
      refreshToken: response.refresh_token ?? previousRefreshToken ?? '',
      expiresAt: Date.now() + response.expires_in * 1000,
    };
    localStorage.setItem(TOKEN_KEY, JSON.stringify(tokens));
    this.tokens.set(tokens);
    return tokens;
  }

  private readTokens(): StoredTokens | null {
    try {
      const raw = localStorage.getItem(TOKEN_KEY);
      return raw ? (JSON.parse(raw) as StoredTokens) : null;
    } catch {
      return null;
    }
  }
}
