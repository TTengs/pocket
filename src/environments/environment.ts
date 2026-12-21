export const environment = {
  spotify: {
    /** Public client ID of the "Pocket" app on the Spotify developer dashboard (not a secret, PKCE flow). */
    clientId: 'ca9b3db304fd47d8a737b706078b6837',
    /** Must match the redirect URI registered on the Spotify dashboard exactly. */
    redirectUri: 'http://127.0.0.1:4200/callback',
    scopes: [
      'streaming',
      'user-read-email',
      'user-read-private',
      'user-read-playback-state',
      'user-modify-playback-state',
    ],
  },
};
