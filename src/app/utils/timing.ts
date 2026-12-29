/**
 * Pure timing model that maps the tab ("score time") onto the recording ("media time").
 *
 * Terminology:
 * - score ms:    alphaTab's synth time, i.e. the position in the tab when played at the file tempo.
 * - media ms:    position in the recording on Spotify where the cursor should be.
 * - reported ms: position reported by the Spotify player. It differs from media ms by the
 *                global latency offset (e.g. Bluetooth delay).
 *
 * The mapping is a piecewise-linear list of anchors: bar 1 (start offset), any number of bar sync
 * points pinned by the user (e.g. where a live recording drifts away from the tab), and the end
 * of the song extrapolated with the effective BPM. alphaTab interpolates linearly in synth time
 * between sync points, which is exactly what `scoreToMedia` does here.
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

/** A user-provided anchor between the start and the end of the song. */
export type TapPoint = Anchor;

/** One played bar (repeats are played, and listed, more than once) in score time. */
export interface BarTime {
  barIndex: number;
  barOccurrence: number;
  startMs: number;
  endMs: number;
  /** Tick range of the played bar (alphaTab's tick cache), when known. */
  startTick?: number;
  endTick?: number;
  /** Beats per bar (time signature numerator), when known. */
  beats?: number;
}

/** Facts about the loaded tab needed for the mapping. */
export interface ScoreTimeline {
  /** Tempo of the file at bar 1, in BPM. */
  fileBpm: number;
  /** Duration of the whole tab at file tempo, in ms (alphaTab's `midiLoaded.endTime`). */
  scoreEndMs: number;
  /** Bar reference of the very end of the tab (last played bar, position 1). */
  end: BarRef;
  /** All played bars in playback order. */
  bars: BarTime[];
}

/** The user's statement "this bar starts at this point in the recording". Persisted per song. */
export interface BarSyncPoint {
  barIndex: number;
  barOccurrence: number;
  mediaMs: number;
}

/** Per-song settings chosen by the user. */
export interface SongSyncSettings {
  /** Manual BPM, overriding the file tempo when set. */
  bpmOverride: number | null;
  /** Where bar 1 starts in the recording, in ms. */
  startOffsetMs: number;
  /** Bars pinned to a point in the recording, for recordings that drift from the tab. */
  syncPoints?: BarSyncPoint[];
}

/** Tick range and tempo changes of a played bar, as found in alphaTab's `tickCache.masterBars`. */
export interface BarTicks {
  barIndex: number;
  start: number;
  end: number;
  /** Absolute tick positions inside `start..end`. */
  tempoChanges: readonly { tick: number; tempo: number }[];
  /** Time signature numerator of the bar. */
  beats?: number;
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

/** MIDI ticks per quarter note used by alphaTab. */
export const TICKS_PER_QUARTER = 960;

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

/**
 * Computes the score time of every played bar from alphaTab's tick lookup, honouring tempo changes
 * the same way alphaTab's MIDI generator accumulates its synth time.
 */
export function barTimesFromTicks(bars: readonly BarTicks[], initialBpm: number): BarTime[] {
  const occurrences = new Map<number, number>();
  const result: BarTime[] = [];
  let tempo = initialBpm > 0 ? initialBpm : 120;
  let ms = 0;
  for (const bar of bars) {
    const occurrence = occurrences.get(bar.barIndex) ?? 0;
    occurrences.set(bar.barIndex, occurrence + 1);
    const startMs = ms;
    let tick = bar.start;
    const changes = [...bar.tempoChanges].sort((a, b) => a.tick - b.tick);
    for (const change of changes) {
      const at = Math.min(Math.max(change.tick, tick), bar.end);
      ms += ticksToMs(at - tick, tempo);
      tick = at;
      if (change.tempo > 0) {
        tempo = change.tempo;
      }
    }
    ms += ticksToMs(bar.end - tick, tempo);
    const time: BarTime = {
      barIndex: bar.barIndex,
      barOccurrence: occurrence,
      startMs,
      endMs: ms,
      startTick: bar.start,
      endTick: bar.end,
    };
    if (bar.beats && bar.beats > 0) {
      time.beats = bar.beats;
    }
    result.push(time);
  }
  return result;
}

function ticksToMs(ticks: number, bpm: number): number {
  return (ticks * 60_000) / (bpm * TICKS_PER_QUARTER);
}

/** The played bar whose start is closest to the given score time. */
export function nearestBar(timeline: ScoreTimeline, scoreMs: number): BarTime | null {
  let best: BarTime | null = null;
  for (const bar of timeline.bars) {
    if (!best || Math.abs(bar.startMs - scoreMs) < Math.abs(best.startMs - scoreMs)) {
      best = bar;
    }
  }
  return best;
}

/** The occurrence of a (0-based) bar index closest to the given score time, for repeated bars. */
export function findBar(
  timeline: ScoreTimeline,
  barIndex: number,
  nearScoreMs: number,
): BarTime | null {
  let best: BarTime | null = null;
  for (const bar of timeline.bars) {
    if (bar.barIndex !== barIndex) {
      continue;
    }
    if (!best || Math.abs(bar.startMs - nearScoreMs) < Math.abs(best.startMs - nearScoreMs)) {
      best = bar;
    }
  }
  return best;
}

/** Turns persisted bar sync points into anchors. Points for bars missing from the tab are skipped. */
export function syncPointsToTaps(
  timeline: ScoreTimeline,
  points: readonly BarSyncPoint[],
): TapPoint[] {
  const taps: TapPoint[] = [];
  for (const p of points) {
    const bar = timeline.bars.find(
      (b) => b.barIndex === p.barIndex && b.barOccurrence === p.barOccurrence,
    );
    if (bar && Number.isFinite(p.mediaMs)) {
      taps.push({
        barIndex: bar.barIndex,
        barOccurrence: bar.barOccurrence,
        barPosition: 0,
        scoreMs: bar.startMs,
        mediaMs: p.mediaMs,
      });
    }
  }
  return taps;
}

/**
 * Adds a sync point, replacing an existing one for the same bar occurrence. With a timeline, older
 * points that contradict the new one (an earlier bar at a later time or vice versa) are dropped,
 * so the newest statement wins instead of being ignored by `buildAnchors`.
 */
export function upsertSyncPoint(
  points: readonly BarSyncPoint[],
  point: BarSyncPoint,
  timeline?: ScoreTimeline,
): BarSyncPoint[] {
  const startOf = (p: BarSyncPoint) =>
    timeline?.bars.find((b) => b.barIndex === p.barIndex && b.barOccurrence === p.barOccurrence)
      ?.startMs;
  const newStart = startOf(point);
  const consistent = (p: BarSyncPoint) => {
    const start = startOf(p);
    if (newStart === undefined || start === undefined) {
      return true;
    }
    return (
      (start < newStart && p.mediaMs < point.mediaMs) ||
      (start > newStart && p.mediaMs > point.mediaMs)
    );
  };
  const order = (p: BarSyncPoint) => startOf(p) ?? p.barIndex;
  return [
    ...points.filter(
      (p) =>
        (p.barIndex !== point.barIndex || p.barOccurrence !== point.barOccurrence) && consistent(p),
    ),
    point,
  ].sort(
    (a, b) => order(a) - order(b) || a.barIndex - b.barIndex || a.barOccurrence - b.barOccurrence,
  );
}

/** Validates sync points read from storage. */
export function sanitizeSyncPoints(value: unknown): BarSyncPoint[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter(
      (p): p is BarSyncPoint =>
        !!p &&
        Number.isInteger(p.barIndex) &&
        p.barIndex >= 0 &&
        Number.isInteger(p.barOccurrence) &&
        p.barOccurrence >= 0 &&
        Number.isFinite(p.mediaMs),
    )
    .map((p) => ({
      barIndex: p.barIndex,
      barOccurrence: p.barOccurrence,
      mediaMs: Math.round(p.mediaMs),
    }));
}

/** Progress of a tap-along run: the bar the last downbeat tap was assigned to. */
export interface TapState {
  /** Index of the tapped bar in `ScoreTimeline.bars` (played order). */
  position: number;
  /** Media time of the tap. */
  mediaMs: number;
  /** Media ms per score ms measured between the last two taps; null after the first tap. */
  ratio: number | null;
}

/** Taps sooner than this fraction of a bar after the previous tap are ignored as double taps. */
export const TAP_DOUBLE_FRACTION = 0.5;
/** A tap that would skip more bars than this starts a new run (e.g. after seeking). */
export const TAP_MAX_SKIPPED_BARS = 4;

/**
 * Assigns a downbeat tap to a played bar. A run continues with the bar whose expected start
 * (extrapolated from the previous tap with the last measured tempo) is closest to the tap, so
 * skipped bars are recognised. The first tap of a run, a tap after seeking backwards or one that
 * skips too many bars goes to `startPosition` when given, otherwise to the bar nearest the cursor.
 * Returns null when the tap should be ignored (double tap, past the last bar, no bars).
 */
export function assignTap(
  timeline: ScoreTimeline,
  anchors: readonly Anchor[],
  mediaMs: number,
  previous: TapState | null,
  startPosition: number | null = null,
): TapState | null {
  const bars = timeline.bars;
  if (bars.length === 0 || !Number.isFinite(mediaMs)) {
    return null;
  }
  if (
    startPosition === null &&
    previous &&
    previous.position < bars.length &&
    mediaMs > previous.mediaMs
  ) {
    const from = bars[previous.position];
    const ratio = previous.ratio ?? localRatio(anchors, from.startMs);
    const expectedAt = (i: number) => previous.mediaMs + (bars[i].startMs - from.startMs) * ratio;
    const next = previous.position + 1;
    if (next >= bars.length) {
      return null;
    }
    if (mediaMs - previous.mediaMs < (expectedAt(next) - previous.mediaMs) * TAP_DOUBLE_FRACTION) {
      return null;
    }
    let best = next;
    const last = Math.min(bars.length - 1, next + TAP_MAX_SKIPPED_BARS + 1);
    for (let i = next + 1; i <= last; i++) {
      if (Math.abs(expectedAt(i) - mediaMs) < Math.abs(expectedAt(best) - mediaMs)) {
        best = i;
      }
    }
    if (best - next <= TAP_MAX_SKIPPED_BARS) {
      const score = bars[best].startMs - from.startMs;
      return { position: best, mediaMs, ratio: (mediaMs - previous.mediaMs) / score };
    }
  }
  const position =
    startPosition ?? bars.indexOf(nearestBar(timeline, mediaToScore(anchors, mediaMs))!);
  if (position < 0 || position >= bars.length) {
    return null;
  }
  return { position, mediaMs, ratio: null };
}

/** Media ms per score ms of the mapping at a score position. */
function localRatio(anchors: readonly Anchor[], scoreMs: number): number {
  const delta = scoreToMedia(anchors, scoreMs + 1_000) - scoreToMedia(anchors, scoreMs);
  return delta > 0 ? delta / 1_000 : 1;
}

/** The tempo the recording is played at between two anchors, relative to the file tempo. */
export function segmentBpm(from: Anchor, to: Anchor, fileBpm: number): number | null {
  const media = to.mediaMs - from.mediaMs;
  const score = to.scoreMs - from.scoreMs;
  if (!(media > 0) || !(score > 0) || !(fileBpm > 0)) {
    return null;
  }
  return (fileBpm * score) / media;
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
 * Converts the position reported by the player into media time for the cursor.
 * A positive latency means the sound reaches the ear later than reported (e.g. Bluetooth),
 * so the cursor is held back by that amount. Latency is wall-clock time: at a playback `rate`
 * other than 1 it covers `latency * rate` ms of the recording.
 */
export function reportedToMedia(reportedMs: number, latencyMs: number, rate = 1): number {
  return reportedMs - clampLatency(latencyMs) * rate;
}

/** Inverse of {@link reportedToMedia}: the player position to seek to for a media time. */
export function mediaToReported(mediaMs: number, latencyMs: number, rate = 1): number {
  return Math.max(0, mediaMs + clampLatency(latencyMs) * rate);
}

/** Differences larger than this between a player report and the extrapolated position are jumps. */
export const POSITION_JUMP_MS = 250;
/** Share of a small difference that is corrected per player report. */
export const POSITION_SMOOTHING = 0.3;

/**
 * Blends a coarse player report (e.g. YouTube's `getCurrentTime()`) into the extrapolated
 * position: jumps (seeks, stalls) are taken as reported, small differences are corrected
 * gradually so the cursor doesn't jitter.
 */
export function smoothPosition(
  predictedMs: number,
  reportedMs: number,
  jumpMs = POSITION_JUMP_MS,
  gain = POSITION_SMOOTHING,
): number {
  const diff = reportedMs - predictedMs;
  return Math.abs(diff) > jumpMs ? reportedMs : predictedMs + diff * gain;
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

/** A loop over whole played bars: positions in `ScoreTimeline.bars`, both inclusive. */
export interface LoopRange {
  from: number;
  to: number;
}

/** A range in media time (ms). */
export interface MediaRange {
  startMs: number;
  endMs: number;
}

/** Puts a loop in order and inside the tab; null when the tab has no bars. */
export function normalizeLoop(timeline: ScoreTimeline, from: number, to: number): LoopRange | null {
  const last = timeline.bars.length - 1;
  if (last < 0 || !Number.isFinite(from) || !Number.isFinite(to)) {
    return null;
  }
  const clamp = (n: number) => Math.min(last, Math.max(0, Math.round(n)));
  const [a, b] = [clamp(from), clamp(to)].sort((x, y) => x - y);
  return { from: a, to: b };
}

/** Position (in `ScoreTimeline.bars`) of the played bar containing a tick, or -1 without ticks. */
export function barPositionAtTick(timeline: ScoreTimeline, tick: number): number {
  const bars = timeline.bars;
  if (bars.length === 0 || bars[0].startTick === undefined || !Number.isFinite(tick)) {
    return -1;
  }
  for (let i = bars.length - 1; i >= 0; i--) {
    if (tick >= (bars[i].startTick ?? 0)) {
      return i;
    }
  }
  return 0;
}

/** Position (in `ScoreTimeline.bars`) of the played bar containing a score time. */
export function barPositionAtScore(timeline: ScoreTimeline, scoreMs: number): number {
  const bars = timeline.bars;
  for (let i = bars.length - 1; i >= 0; i--) {
    if (scoreMs >= bars[i].startMs) {
      return i;
    }
  }
  return bars.length > 0 ? 0 : -1;
}

/** Score time of a tick, linear inside its bar. */
export function tickToScoreMs(timeline: ScoreTimeline, tick: number): number {
  const i = barPositionAtTick(timeline, tick);
  if (i < 0) {
    return 0;
  }
  const bar = timeline.bars[i];
  const span = (bar.endTick ?? 0) - (bar.startTick ?? 0);
  const f = span > 0 ? Math.min(1, Math.max(0, (tick - bar.startTick!) / span)) : 0;
  return bar.startMs + f * (bar.endMs - bar.startMs);
}

/** Tick margin alphaTab keeps before the end of a selected range so the next bar doesn't sound. */
export const LOOP_END_TICK_MARGIN = 50;

/** alphaTab playback range (ticks) for a loop, or null when ticks are unknown. */
export function loopTicks(
  timeline: ScoreTimeline,
  loop: LoopRange,
): { startTick: number; endTick: number } | null {
  const from = timeline.bars[loop.from];
  const to = timeline.bars[loop.to];
  if (from?.startTick === undefined || to?.endTick === undefined) {
    return null;
  }
  return {
    startTick: from.startTick,
    endTick: Math.max(from.startTick + 1, to.endTick - LOOP_END_TICK_MARGIN),
  };
}

/** The whole bars covered by a tick range (e.g. a selection dragged in alphaTab). */
export function loopFromTicks(
  timeline: ScoreTimeline,
  startTick: number,
  endTick: number,
): LoopRange | null {
  const from = barPositionAtTick(timeline, startTick);
  const to = barPositionAtTick(timeline, endTick);
  return from < 0 || to < 0 ? null : normalizeLoop(timeline, from, to);
}

/** Media time range of a loop: from the start of its first bar to the end of its last bar. */
export function loopMediaRange(
  timeline: ScoreTimeline,
  anchors: readonly Anchor[],
  loop: LoopRange,
): MediaRange | null {
  const from = timeline.bars[loop.from];
  const to = timeline.bars[loop.to];
  if (!from || !to) {
    return null;
  }
  return {
    startMs: scoreToMedia(anchors, from.startMs),
    endMs: scoreToMedia(anchors, to.endMs),
  };
}

/** One metronome click in media time. */
export interface Click {
  mediaMs: number;
  /** First beat of the bar. */
  accent: boolean;
}

/**
 * One bar of count-in clicks leading into a played bar: as many clicks as the bar has beats, spaced
 * by the bar's length in the recording, the last one a beat before the bar starts.
 */
export function countInClicks(
  timeline: ScoreTimeline,
  anchors: readonly Anchor[],
  position: number,
): Click[] {
  const bar = timeline.bars[position];
  if (!bar) {
    return [];
  }
  const start = scoreToMedia(anchors, bar.startMs);
  const length = scoreToMedia(anchors, bar.endMs) - start;
  const beats = bar.beats && bar.beats > 0 ? bar.beats : 4;
  if (!(length > 0)) {
    return [];
  }
  const beat = length / beats;
  return Array.from({ length: beats }, (_, i) => ({
    mediaMs: start - length + i * beat,
    accent: i === 0,
  }));
}
