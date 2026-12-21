import {
  Anchor,
  barTimesFromTicks,
  buildAnchors,
  findBar,
  nearestBar,
  sanitizeSyncPoints,
  segmentBpm,
  syncPointsToTaps,
  upsertSyncPoint,
  clampLatency,
  effectiveBpm,
  interpolatePosition,
  mediaToReported,
  mediaToScore,
  reportedToMedia,
  ScoreTimeline,
  scoreToMedia,
  songSettingsKey,
  tempoRatio,
  toFlatSyncPoints,
} from './timing';

const timeline: ScoreTimeline = {
  fileBpm: 120,
  scoreEndMs: 60_000,
  end: { barIndex: 29, barOccurrence: 0, barPosition: 1 },
  // 30 bars of 4/4 at 120 BPM: 2 s each.
  bars: Array.from({ length: 30 }, (_, i) => ({
    barIndex: i,
    barOccurrence: 0,
    startMs: i * 2_000,
    endMs: (i + 1) * 2_000,
  })),
};

describe('timing', () => {
  describe('effectiveBpm / tempoRatio', () => {
    it('uses the file tempo without an override', () => {
      expect(effectiveBpm(120, null)).toBe(120);
      expect(tempoRatio(120, null)).toBe(1);
    });

    it('uses a valid manual override', () => {
      expect(effectiveBpm(120, 96)).toBe(96);
      expect(tempoRatio(120, 96)).toBeCloseTo(1.25);
    });

    it('ignores invalid overrides', () => {
      expect(effectiveBpm(120, 0)).toBe(120);
      expect(effectiveBpm(120, Number.NaN)).toBe(120);
      expect(effectiveBpm(120, 10_000)).toBe(120);
    });

    it('falls back to ratio 1 for a broken file tempo', () => {
      expect(tempoRatio(0, 100)).toBe(1);
    });
  });

  describe('buildAnchors', () => {
    it('maps bar 1 to the start offset and the end at file tempo', () => {
      const anchors = buildAnchors(timeline, { bpmOverride: null, startOffsetMs: 2_000 });
      expect(anchors).toEqual([
        { barIndex: 0, barOccurrence: 0, barPosition: 0, scoreMs: 0, mediaMs: 2_000 },
        { barIndex: 29, barOccurrence: 0, barPosition: 1, scoreMs: 60_000, mediaMs: 62_000 },
      ]);
    });

    it('stretches the end anchor by the BPM override', () => {
      const anchors = buildAnchors(timeline, { bpmOverride: 100, startOffsetMs: 1_000 });
      // 60 s at 120 BPM takes 72 s at 100 BPM.
      expect(anchors.at(-1)!.mediaMs).toBeCloseTo(73_000);
    });

    it('inserts tap points and extrapolates the end from the last tap', () => {
      const taps: Anchor[] = [
        { barIndex: 10, barOccurrence: 0, barPosition: 0, scoreMs: 20_000, mediaMs: 23_000 },
      ];
      const anchors = buildAnchors(timeline, { bpmOverride: null, startOffsetMs: 1_000 }, taps);
      expect(anchors.map((a) => a.mediaMs)).toEqual([1_000, 23_000, 63_000]);
    });

    it('lets a tap on bar 1 replace the start offset', () => {
      const taps: Anchor[] = [
        { barIndex: 0, barOccurrence: 0, barPosition: 0, scoreMs: 0, mediaMs: 500 },
      ];
      const anchors = buildAnchors(timeline, { bpmOverride: null, startOffsetMs: 9_999 }, taps);
      expect(anchors[0].mediaMs).toBe(500);
      expect(anchors).toHaveLength(2);
    });

    it('drops taps that would break monotonicity', () => {
      const taps: Anchor[] = [
        { barIndex: 5, barOccurrence: 0, barPosition: 0, scoreMs: 10_000, mediaMs: 12_000 },
        { barIndex: 8, barOccurrence: 0, barPosition: 0, scoreMs: 16_000, mediaMs: 11_000 },
      ];
      const anchors = buildAnchors(timeline, { bpmOverride: null, startOffsetMs: 2_000 }, taps);
      expect(anchors.map((a) => a.barIndex)).toEqual([0, 5, 29]);
    });

    it('returns only the start anchor for an empty score', () => {
      const anchors = buildAnchors(
        { ...timeline, scoreEndMs: 0 },
        { bpmOverride: null, startOffsetMs: 0 },
      );
      expect(anchors).toHaveLength(1);
    });
  });

  describe('toFlatSyncPoints', () => {
    it('produces alphaTab flat sync points with rounded offsets', () => {
      const anchors = buildAnchors(timeline, { bpmOverride: 90, startOffsetMs: 1_234.6 });
      expect(toFlatSyncPoints(anchors)).toEqual([
        { barIndex: 0, barOccurence: 0, barPosition: 0, millisecondOffset: 1_235 },
        { barIndex: 29, barOccurence: 0, barPosition: 1, millisecondOffset: 81_235 },
      ]);
    });
  });

  describe('scoreToMedia / mediaToScore', () => {
    const anchors = buildAnchors(timeline, { bpmOverride: 60, startOffsetMs: 3_000 });

    it('interpolates inside the song', () => {
      expect(scoreToMedia(anchors, 0)).toBe(3_000);
      expect(scoreToMedia(anchors, 30_000)).toBe(63_000);
      expect(mediaToScore(anchors, 63_000)).toBe(30_000);
    });

    it('extrapolates before bar 1 and after the end', () => {
      expect(mediaToScore(anchors, 1_000)).toBe(-1_000);
      expect(scoreToMedia(anchors, 70_000)).toBe(143_000);
    });

    it('round-trips', () => {
      for (const ms of [0, 1, 12_345, 59_999]) {
        expect(mediaToScore(anchors, scoreToMedia(anchors, ms))).toBeCloseTo(ms);
      }
    });

    it('handles piecewise segments from taps', () => {
      const tapped = buildAnchors(timeline, { bpmOverride: null, startOffsetMs: 0 }, [
        { barIndex: 10, barOccurrence: 0, barPosition: 0, scoreMs: 20_000, mediaMs: 30_000 },
      ]);
      expect(scoreToMedia(tapped, 10_000)).toBe(15_000);
      expect(scoreToMedia(tapped, 40_000)).toBe(50_000);
    });

    it('is the identity without anchors', () => {
      expect(scoreToMedia([], 42)).toBe(42);
      expect(mediaToScore([], 42)).toBe(42);
    });

    it('shifts with slope 1 for a single anchor', () => {
      const single = buildAnchors(
        { ...timeline, scoreEndMs: 0 },
        { bpmOverride: null, startOffsetMs: 500 },
      );
      expect(scoreToMedia(single, 100)).toBe(600);
      expect(mediaToScore(single, 600)).toBe(100);
    });
  });

  describe('latency', () => {
    it('holds the cursor back for positive latency', () => {
      expect(reportedToMedia(10_000, 200)).toBe(9_800);
      expect(mediaToReported(9_800, 200)).toBe(10_000);
    });

    it('moves the cursor ahead for negative latency', () => {
      expect(reportedToMedia(10_000, -150)).toBe(10_150);
    });

    it('clamps latency to the slider range and seek positions to >= 0', () => {
      expect(clampLatency(900)).toBe(500);
      expect(clampLatency(-900)).toBe(-500);
      expect(clampLatency(Number.NaN)).toBe(0);
      expect(mediaToReported(100, -300)).toBe(0);
    });
  });

  describe('interpolatePosition', () => {
    it('advances while playing', () => {
      expect(interpolatePosition(1_000, 100, 350, true)).toBe(1_250);
    });

    it('stays put while paused', () => {
      expect(interpolatePosition(1_000, 100, 350, false)).toBe(1_000);
    });

    it('never exceeds the duration and ignores clock skew', () => {
      expect(interpolatePosition(1_000, 100, 10_000, true, 2_000)).toBe(2_000);
      expect(interpolatePosition(1_000, 500, 100, true)).toBe(1_000);
    });
  });

  describe('barTimesFromTicks', () => {
    const bar = 3_840; // one 4/4 bar in ticks

    it('accumulates constant-tempo bars', () => {
      const times = barTimesFromTicks(
        [0, 1, 2].map((i) => ({
          barIndex: i,
          start: i * bar,
          end: (i + 1) * bar,
          tempoChanges: [],
        })),
        75,
      );
      expect(times.map((t) => t.startMs)).toEqual([0, 3_200, 6_400]);
      expect(times[2].endMs).toBe(9_600);
    });

    it('applies tempo changes from their tick onwards', () => {
      const times = barTimesFromTicks(
        [
          { barIndex: 0, start: 0, end: bar, tempoChanges: [{ tick: 0, tempo: 120 }] },
          {
            barIndex: 1,
            start: bar,
            end: 2 * bar,
            tempoChanges: [{ tick: bar + 1_920, tempo: 60 }],
          },
          { barIndex: 2, start: 2 * bar, end: 3 * bar, tempoChanges: [] },
        ],
        100,
      );
      // bar 0 at 120 = 2000 ms; bar 1: 2 beats at 120 (1000) + 2 beats at 60 (2000); bar 2 at 60 = 4000.
      expect(times.map((t) => [t.startMs, t.endMs])).toEqual([
        [0, 2_000],
        [2_000, 5_000],
        [5_000, 9_000],
      ]);
    });

    it('numbers repeated bars by occurrence', () => {
      const times = barTimesFromTicks(
        [0, 1, 0, 1, 2].map((barIndex, i) => ({
          barIndex,
          start: i * bar,
          end: (i + 1) * bar,
          tempoChanges: [],
        })),
        120,
      );
      expect(times.map((t) => `${t.barIndex}.${t.barOccurrence}`)).toEqual([
        '0.0',
        '1.0',
        '0.1',
        '1.1',
        '2.0',
      ]);
    });
  });

  describe('bar lookup', () => {
    it('finds the bar whose start is nearest', () => {
      expect(nearestBar(timeline, 4_900)?.barIndex).toBe(2);
      expect(nearestBar(timeline, 5_100)?.barIndex).toBe(3);
      expect(nearestBar({ ...timeline, bars: [] }, 0)).toBeNull();
    });

    it('picks the nearest occurrence of a repeated bar', () => {
      const repeated: ScoreTimeline = {
        ...timeline,
        bars: [
          { barIndex: 0, barOccurrence: 0, startMs: 0, endMs: 2_000 },
          { barIndex: 0, barOccurrence: 1, startMs: 2_000, endMs: 4_000 },
          { barIndex: 1, barOccurrence: 0, startMs: 4_000, endMs: 6_000 },
        ],
      };
      expect(findBar(repeated, 0, 3_500)?.barOccurrence).toBe(1);
      expect(findBar(repeated, 0, 0)?.barOccurrence).toBe(0);
      expect(findBar(repeated, 7, 0)).toBeNull();
    });
  });

  describe('bar sync points', () => {
    it('become anchors at the start of their bar', () => {
      const taps = syncPointsToTaps(timeline, [
        { barIndex: 10, barOccurrence: 0, mediaMs: 21_500 },
        { barIndex: 99, barOccurrence: 0, mediaMs: 1 },
      ]);
      expect(taps).toEqual([
        { barIndex: 10, barOccurrence: 0, barPosition: 0, scoreMs: 20_000, mediaMs: 21_500 },
      ]);
    });

    it('fix drift after the pinned bar without moving earlier bars', () => {
      // Recording is in time until bar 11, which arrives 800 ms late; tempo stays the same after.
      const taps = syncPointsToTaps(timeline, [
        { barIndex: 10, barOccurrence: 0, mediaMs: 21_800 },
      ]);
      const anchors = buildAnchors(timeline, { bpmOverride: null, startOffsetMs: 1_000 }, taps);
      expect(scoreToMedia(anchors, 0)).toBe(1_000);
      expect(scoreToMedia(anchors, 20_000)).toBe(21_800);
      expect(scoreToMedia(anchors, 10_000)).toBe(11_400);
      expect(scoreToMedia(anchors, 40_000)).toBe(41_800);
      expect(mediaToScore(anchors, 41_800)).toBe(40_000);
    });

    it('pinning bar 1 replaces the start offset', () => {
      const taps = syncPointsToTaps(timeline, [{ barIndex: 0, barOccurrence: 0, mediaMs: 3_000 }]);
      const anchors = buildAnchors(timeline, { bpmOverride: null, startOffsetMs: 1_000 }, taps);
      expect(anchors[0].mediaMs).toBe(3_000);
    });

    it('upsert replaces the point for the same bar and keeps bar order', () => {
      let points = upsertSyncPoint([], { barIndex: 20, barOccurrence: 0, mediaMs: 40_000 });
      points = upsertSyncPoint(points, { barIndex: 5, barOccurrence: 0, mediaMs: 10_000 });
      points = upsertSyncPoint(points, { barIndex: 20, barOccurrence: 0, mediaMs: 41_000 });
      expect(points).toEqual([
        { barIndex: 5, barOccurrence: 0, mediaMs: 10_000 },
        { barIndex: 20, barOccurrence: 0, mediaMs: 41_000 },
      ]);
    });

    it('upsert drops older points that contradict the new one', () => {
      const points = [
        { barIndex: 5, barOccurrence: 0, mediaMs: 11_000 },
        { barIndex: 10, barOccurrence: 0, mediaMs: 21_000 },
        { barIndex: 20, barOccurrence: 0, mediaMs: 41_000 },
      ];
      // Bar 15 at 10 s contradicts bars 5 (11 s) and 10 (21 s) but not bar 20.
      expect(
        upsertSyncPoint(points, { barIndex: 15, barOccurrence: 0, mediaMs: 10_000 }, timeline),
      ).toEqual([
        { barIndex: 15, barOccurrence: 0, mediaMs: 10_000 },
        { barIndex: 20, barOccurrence: 0, mediaMs: 41_000 },
      ]);
    });

    it('sanitizes stored points', () => {
      expect(sanitizeSyncPoints(null)).toEqual([]);
      expect(
        sanitizeSyncPoints([
          { barIndex: 3, barOccurrence: 0, mediaMs: 1_000.4 },
          { barIndex: -1, barOccurrence: 0, mediaMs: 5 },
          { barIndex: 2, barOccurrence: 0, mediaMs: 'x' },
          null,
        ]),
      ).toEqual([{ barIndex: 3, barOccurrence: 0, mediaMs: 1_000 }]);
    });

    it('reports the tempo the recording plays at between anchors', () => {
      const a: Anchor = {
        barIndex: 0,
        barOccurrence: 0,
        barPosition: 0,
        scoreMs: 0,
        mediaMs: 1_000,
      };
      const b: Anchor = {
        barIndex: 10,
        barOccurrence: 0,
        barPosition: 0,
        scoreMs: 20_000,
        mediaMs: 21_000,
      };
      expect(segmentBpm(a, b, 120)).toBe(120);
      expect(segmentBpm(a, { ...b, mediaMs: 41_000 }, 120)).toBe(60);
      expect(segmentBpm(b, a, 120)).toBeNull();
    });
  });

  it('builds a song settings key from track id and file name', () => {
    expect(songSettingsKey('abc123', 'creep.gp')).toBe('pocket.song.abc123::creep.gp');
  });
});
