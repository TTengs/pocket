export const environment = {
  spotify: {
    /** Public client ID of the "Pocket" app on the Spotify developer dashboard (not a secret, PKCE flow). */
    clientId: 'ca9b3db304fd47d8a737b706078b6837',
    /**
     * Must match a redirect URI registered on the Spotify dashboard exactly. Locally that is the
     * 127.0.0.1 URI (Spotify rejects localhost); when hosted it is the site's own /callback.
     */
    redirectUri: ['localhost', '127.0.0.1'].includes(location.hostname)
      ? 'http://127.0.0.1:4200/callback'
      : `${location.origin}/callback`,
    scopes: [
      'streaming',
      'user-read-email',
      'user-read-private',
      'user-read-playback-state',
      'user-modify-playback-state',
    ],
  },
};
