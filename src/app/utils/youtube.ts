const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const HOSTS = new Set(['youtube.com', 'youtube-nocookie.com', 'youtu.be']);

/**
 * Extracts the video ID from a YouTube link (watch, youtu.be, shorts, embed, live, mobile and
 * music links) or a bare 11 character ID. Returns null when there is none.
 */
export function parseYouTubeId(input: string): string | null {
  const text = input.trim();
  if (VIDEO_ID.test(text)) {
    return text;
  }
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
  if (!HOSTS.has(host)) {
    return null;
  }
  const candidate =
    host === 'youtu.be'
      ? url.pathname.split('/')[1]
      : (url.searchParams.get('v') ??
        url.pathname.match(/^\/(?:embed|shorts|live|v)\/([^/]+)/)?.[1] ??
        null);
  return candidate && VIDEO_ID.test(candidate) ? candidate : null;
}

/** A YouTube search for the song, or null without a title. */
export function youTubeSearchUrl(title: string | null, artist: string | null): string | null {
  const query = [title, artist]
    .map((s) => s?.trim())
    .filter(Boolean)
    .join(' ');
  return title?.trim()
    ? `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`
    : null;
}

/** localStorage key for the video last used with a tab file. */
export function youTubeVideoKey(gpFileName: string): string {
  return `pocket.youtube.video.${gpFileName}`;
}

export function youTubeThumbnailUrl(videoId: string): string {
  return `https://i.ytimg.com/vi/${videoId}/default.jpg`;
}

/** Human readable text for the YouTube player's `onError` codes. */
export function youTubeErrorMessage(code: number): string {
  switch (code) {
    case 2:
      return 'That is not a valid YouTube video ID.';
    case 5:
      return 'The YouTube player could not play this video.';
    case 100:
      return 'The YouTube video was not found (removed or private).';
    case 101:
    case 150:
      return "The video's owner doesn't allow it to be played in other apps. Try another upload of the song.";
    default:
      return `YouTube player error ${code}.`;
  }
}
