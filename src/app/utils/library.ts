/** Guitar Pro file extensions accepted by alphaTab. */
export const TAB_EXTENSIONS = ['.gp', '.gp3', '.gp4', '.gp5', '.gpx', '.gp7', '.gp8'];

const TAB_EXT = /\.(gp[3-8]?|gpx)$/i;
const JSON_EXT = /\.json$/i;

export interface LibraryUpload {
  name: string;
  kind: 'tab' | 'timing';
}

/**
 * Maps an uploaded file name to a library tab name: `Song.gp5` is the tab `Song`, and its timing
 * file may be called `Song.json` (as in public/samples) or `Song.gp5.json` (as saved for local files).
 * Returns null for unsupported files.
 */
export function libraryUpload(fileName: string): LibraryUpload | null {
  const timing = JSON_EXT.test(fileName);
  const base = timing ? fileName.replace(JSON_EXT, '') : fileName;
  if (!timing && !TAB_EXT.test(base)) {
    return null;
  }
  const name = base.replace(TAB_EXT, '').trim();
  return isValidLibraryName(name) ? { name, kind: timing ? 'timing' : 'tab' } : null;
}

/** Mirrors the server's rules (server/internal/store): names become file names. */
export function isValidLibraryName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= 200 &&
    name === name.trim() &&
    !name.startsWith('.') &&
    // eslint-disable-next-line no-control-regex
    !/[/\\:\u0000-\u001f\u007f]/.test(name)
  );
}

export interface ArtistSong {
  artist: string;
  song: string;
}

/** Splits a file name in the library's `Artist - Song` style; null when it doesn't look like one. */
export function parseArtistSong(fileName: string): ArtistSong | null {
  const base = fileName.replace(TAB_EXT, '').trim();
  const match = /^(.+?)\s+[-–—]\s+(.+)$/.exec(base);
  if (!match) {
    return null;
  }
  const [artist, song] = [match[1].trim(), match[2].trim()];
  return artist && song ? { artist, song } : null;
}

/** The library name of a tab: `Artist - Song`. */
export function libraryTabName({ artist, song }: ArtistSong): string {
  return `${artist.trim()} - ${song.trim()}`;
}
