/**
 * Pure timing model that maps the tab ("score time") onto the recording ("media time").
 *
 * Terminology:
 * - score ms:    alphaTab's synth time, i.e. the position in the tab when played at the file tempo.
 * - media ms:    position in the recording on Spotify where the cursor should be.
 * - reported ms: position reported by the Spotify player. It differs from media ms by the
 *                global latency offset (e.g. Bluetooth delay).
 *
 * The mapping is a piecewise-linear list of anchors. Today there are only two (bar 1 and the
 * end of the song, derived from BPM and start offset), but per-bar tap points can be inserted
 * later via `buildAnchors(..., taps)` without changing anything downstream.
 *
 * This module has no runtime dependency on alphaTab or Angular so it can be unit tested in isolation.
 */

/** Position in the tab expressed the way alphaTab sync points address it. */
export interface BarRef {
  /** Index of the master bar (0-based). */
  barIndex: number;
  /** Which repetition of the bar this is (0 = first time played), relevant for repeats. */
  barOccurrence: number;
  /** Position inside the bar, 0 = start of the bar, 1 = end of the bar. */
  barPosition: number;
}

/** An anchor ties a point in the tab to a point in the recording. */
export interface Anchor extends BarRef {
  scoreMs: number;
  mediaMs: number;
}

/** A user-provided sync point (e.g. from a future tap-to-sync feature). */
export type TapPoint = Anchor;

/** Facts about the loaded tab needed for the mapping. */
export interface ScoreTimeline {
  /** Tempo of the file at bar 1, in BPM. */
  fileBpm: number;
  /** Duration of the whole tab at file tempo, in ms (alphaTab's `midiLoaded.endTime`). */
  scoreEndMs: number;
  /** Bar reference of the very end of the tab (last played bar, position 1). */
  end: BarRef;
}

/** Per-song settings chosen by the user. */
export interface SongSyncSettings {
  /** Manual BPM, overriding the file tempo when set. */
  bpmOverride: number | null;
  /** Where bar 1 starts in the recording, in ms. */
  startOffsetMs: number;
}

/** alphaTab's `FlatSyncPoint` shape (kept structural so this module stays dependency free). */
export interface FlatSyncPointLike {
  barIndex: number;
  barOccurence: number;
  barPosition: number;
  millisecondOffset: number;
}

export const MIN_BPM = 20;
export const MAX_BPM = 400;
export const LATENCY_MIN_MS = -500;
export const LATENCY_MAX_MS = 500;

const START: BarRef = { barIndex: 0, barOccurrence: 0, barPosition: 0 };

export function isValidBpm(bpm: number | null | undefined): bpm is number {
  return typeof bpm === 'number' && Number.isFinite(bpm) && bpm >= MIN_BPM && bpm <= MAX_BPM;
}

/** The BPM the recording is played at: the manual override if valid, otherwise the file tempo. */
export function effectiveBpm(fileBpm: number, bpmOverride: number | null | undefined): number {
  return isValidBpm(bpmOverride) ? bpmOverride : fileBpm;
}

/** How many media ms correspond to one score ms (> 1 means the recording is slower than the file). */
export function tempoRatio(fileBpm: number, bpmOverride: number | null | undefined): number {
  if (!(fileBpm > 0)) {
    return 1;
  }
  return fileBpm / effectiveBpm(fileBpm, bpmOverride);
}

/**
 * Builds the ordered anchor list for the given tab and settings.
 * Without taps this is the start anchor (bar 1 at `startOffsetMs`) and an end anchor
 * computed from the effective BPM. Taps are inserted in score order; the end anchor is
 * extrapolated from the last tap using the effective BPM. Taps that would make media
 * time non-increasing are dropped so the mapping always stays monotonic.
 */
export function buildAnchors(
  timeline: ScoreTimeline,
  settings: SongSyncSettings,
  taps: readonly TapPoint[] = [],
): Anchor[] {
  const ratio = tempoRatio(timeline.fileBpm, settings.bpmOverride);
  const scoreEnd = Math.max(0, timeline.scoreEndMs);

  const start: Anchor = { ...START, scoreMs: 0, mediaMs: settings.startOffsetMs };
  const tapByScore = taps
    .filter((t) => t.scoreMs >= 0 && t.scoreMs < scoreEnd)
    .slice()
    .sort((a, b) => a.scoreMs - b.scoreMs);

  let anchors: Anchor[] = [start];
  for (const tap of tapByScore) {
    if (tap.scoreMs === 0) {
      // A tap on bar 1 replaces the start offset.
      anchors = [{ ...tap }];
      continue;
    }
    const prev = anchors.at(-1)!;
    if (tap.scoreMs > prev.scoreMs && tap.mediaMs > prev.mediaMs) {
      anchors.push({ ...tap });
    }
  }

  const last = anchors.at(-1)!;
  if (scoreEnd > last.scoreMs) {
    anchors.push({
      ...timeline.end,
      scoreMs: scoreEnd,
      mediaMs: last.mediaMs + (scoreEnd - last.scoreMs) * ratio,
    });
  }
  return anchors;
}

/** Converts anchors into alphaTab flat sync points (`score.applyFlatSyncPoints`). */
export function toFlatSyncPoints(anchors: readonly Anchor[]): FlatSyncPointLike[] {
  return anchors.map((a) => ({
    barIndex: a.barIndex,
    barOccurence: a.barOccurrence,
    barPosition: a.barPosition,
    millisecondOffset: Math.round(a.mediaMs),
  }));
}

function interpolate(
  anchors: readonly Anchor[],
  value: number,
  from: 'scoreMs' | 'mediaMs',
  to: 'scoreMs' | 'mediaMs',
  fallbackSlope: number,
): number {
  if (anchors.length === 0) {
    return value;
  }
  if (anchors.length === 1) {
    return anchors[0][to] + (value - anchors[0][from]) * fallbackSlope;
  }
  let i = 0;
  while (i < anchors.length - 2 && value >= anchors[i + 1][from]) {
    i++;
  }
  const a = anchors[i];
  const b = anchors[i + 1];
  const span = b[from] - a[from];
  if (span === 0) {
    return a[to];
  }
  return a[to] + ((value - a[from]) / span) * (b[to] - a[to]);
}

/** Media position (ms) of a score position (ms). Extrapolates beyond the first/last anchor. */
export function scoreToMedia(anchors: readonly Anchor[], scoreMs: number): number {
  return interpolate(anchors, scoreMs, 'scoreMs', 'mediaMs', 1);
}

/** Score position (ms) of a media position (ms). Extrapolates beyond the first/last anchor. */
export function mediaToScore(anchors: readonly Anchor[], mediaMs: number): number {
  return interpolate(anchors, mediaMs, 'mediaMs', 'scoreMs', 1);
}

export function clampLatency(latencyMs: number): number {
  if (!Number.isFinite(latencyMs)) {
    return 0;
  }
  return Math.min(LATENCY_MAX_MS, Math.max(LATENCY_MIN_MS, latencyMs));
}

/**
 * Converts the position reported by Spotify into media time for the cursor.
 * A positive latency means the sound reaches the ear later than reported (e.g. Bluetooth),
 * so the cursor is held back by that amount.
 */
export function reportedToMedia(reportedMs: number, latencyMs: number): number {
  return reportedMs - clampLatency(latencyMs);
}

/** Inverse of {@link reportedToMedia}: the Spotify position to seek to for a media time. */
export function mediaToReported(mediaMs: number, latencyMs: number): number {
  return Math.max(0, mediaMs + clampLatency(latencyMs));
}

/**
 * Extrapolates a playback position between player updates.
 * `rate` is the playback rate (1 = realtime).
 */
export function interpolatePosition(
  lastPositionMs: number,
  lastUpdateAt: number,
  now: number,
  playing: boolean,
  durationMs?: number,
  rate = 1,
): number {
  const pos = playing ? lastPositionMs + Math.max(0, now - lastUpdateAt) * rate : lastPositionMs;
  return durationMs && durationMs > 0 ? Math.min(pos, durationMs) : pos;
}

/** localStorage key for per-song settings: one entry per Spotify track + tab file pair. */
export function songSettingsKey(spotifyTrackId: string, gpFileName: string): string {
  return `pocket.song.${spotifyTrackId}::${gpFileName}`;
}
