/** Global player volume (0..1), shared by Spotify, YouTube and the synth. */
export const VOLUME_KEY = 'pocket.volume';
export const DEFAULT_VOLUME = 0.8;

export function clampVolume(volume: number): number {
  return Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : DEFAULT_VOLUME;
}

export function readVolume(): number {
  const raw = localStorage.getItem(VOLUME_KEY);
  return raw === null ? DEFAULT_VOLUME : clampVolume(Number(raw));
}

export function storeVolume(volume: number): void {
  localStorage.setItem(VOLUME_KEY, String(volume));
}
