import {
  Anchor,
  assignTap,
  barPositionAtScore,
  barPositionAtTick,
  countInClicks,
  loopFromTicks,
  loopMediaRange,
  loopTicks,
  normalizeLoop,
  tickToScoreMs,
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
  smoothPosition,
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

    it('scales latency with the playback rate (latency is wall-clock time)', () => {
      expect(reportedToMedia(10_000, 200, 0.5)).toBe(9_900);
      expect(mediaToReported(9_900, 200, 0.5)).toBe(10_000);
      expect(reportedToMedia(10_000, 200, 1.5)).toBe(9_700);
    });
  });

  describe('smoothPosition', () => {
    it('corrects small differences gradually', () => {
      expect(smoothPosition(1_000, 1_100)).toBeCloseTo(1_030);
      expect(smoothPosition(1_000, 900)).toBeCloseTo(970);
    });

    it('takes jumps as reported', () => {
      expect(smoothPosition(1_000, 5_000)).toBe(5_000);
      expect(smoothPosition(5_000, 1_000)).toBe(1_000);
    });

    it('honours custom thresholds', () => {
      expect(smoothPosition(1_000, 1_100, 50)).toBe(1_100);
      expect(smoothPosition(1_000, 1_100, 250, 1)).toBe(1_100);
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

  describe('assignTap', () => {
    // Bar 1 at 1 s, file tempo: bar n (0-based) starts at 1000 + 2000 n media ms.
    const anchors = buildAnchors(timeline, { bpmOverride: null, startOffsetMs: 1_000 });

    it('assigns the first tap to the bar nearest the cursor', () => {
      expect(assignTap(timeline, anchors, 11_050, null)).toEqual({
        position: 5,
        mediaMs: 11_050,
        ratio: null,
      });
    });

    it('assigns the first tap to an explicit start bar', () => {
      expect(assignTap(timeline, anchors, 11_050, null, 7)?.position).toBe(7);
      const previous = { position: 5, mediaMs: 11_050, ratio: null };
      expect(assignTap(timeline, anchors, 13_000, previous, 2)?.position).toBe(2);
    });

    it('continues with the next bar and measures the tempo', () => {
      const tap = assignTap(timeline, anchors, 13_200, {
        position: 5,
        mediaMs: 11_050,
        ratio: null,
      });
      expect(tap?.position).toBe(6);
      expect(tap?.ratio).toBeCloseTo(1.075);
    });

    it('recognises skipped bars using the measured tempo', () => {
      const previous = { position: 5, mediaMs: 11_050, ratio: 1.25 };
      // 3 bars later at the slower measured tempo: 11050 + 3 * 2500.
      expect(assignTap(timeline, anchors, 18_600, previous)?.position).toBe(8);
      // At the file tempo this would have been 4 bars.
      expect(assignTap(timeline, anchors, 18_600, { ...previous, ratio: 1 })?.position).toBe(9);
    });

    it('ignores double taps', () => {
      expect(
        assignTap(timeline, anchors, 11_500, { position: 5, mediaMs: 11_050, ratio: null }),
      ).toBe(null);
    });

    it('starts a new run after seeking backwards', () => {
      const tap = assignTap(timeline, anchors, 5_050, { position: 10, mediaMs: 21_000, ratio: 1 });
      expect(tap).toEqual({ position: 2, mediaMs: 5_050, ratio: null });
    });

    it('starts a new run when too many bars would be skipped', () => {
      const tap = assignTap(timeline, anchors, 27_050, {
        position: 5,
        mediaMs: 11_050,
        ratio: null,
      });
      expect(tap).toEqual({ position: 13, mediaMs: 27_050, ratio: null });
    });

    it('ignores taps after the last bar', () => {
      expect(
        assignTap(timeline, anchors, 61_000, { position: 29, mediaMs: 59_000, ratio: 1 }),
      ).toBe(null);
    });

    it('follows a band that keeps slowing down', () => {
      let state = assignTap(timeline, anchors, 1_000, null);
      let at = 1_000;
      let barMs = 2_000;
      for (let bar = 1; bar < 20; bar++) {
        barMs *= 1.03;
        at += barMs;
        state = assignTap(timeline, anchors, at, state);
        expect(state?.position).toBe(bar);
      }
    });
  });

  describe('loops and count-in', () => {
    // 3 bars at 120 BPM, 4/4 then 3/4 then 4/4; bar 1 is repeated (played twice).
    const ticked: ScoreTimeline = {
      fileBpm: 120,
      scoreEndMs: 7_000,
      end: { barIndex: 2, barOccurrence: 0, barPosition: 1 },
      bars: barTimesFromTicks(
        [
          { barIndex: 0, start: 0, end: 3_840, tempoChanges: [], beats: 4 },
          { barIndex: 1, start: 3_840, end: 6_720, tempoChanges: [], beats: 3 },
          { barIndex: 1, start: 6_720, end: 9_600, tempoChanges: [], beats: 3 },
          { barIndex: 2, start: 9_600, end: 13_440, tempoChanges: [], beats: 4 },
        ],
        120,
      ),
    };
    // Recording starts bar 1 at 1 s and is played at 60 BPM (twice as slow).
    const slow = buildAnchors(ticked, { bpmOverride: 60, startOffsetMs: 1_000 });

    it('keeps ticks and beats on bar times', () => {
      expect(ticked.bars.map((b) => [b.startTick, b.endTick, b.beats])).toEqual([
        [0, 3_840, 4],
        [3_840, 6_720, 3],
        [6_720, 9_600, 3],
        [9_600, 13_440, 4],
      ]);
    });

    it('finds the played bar at a tick or score time', () => {
      expect(barPositionAtTick(ticked, 0)).toBe(0);
      expect(barPositionAtTick(ticked, 3_839)).toBe(0);
      expect(barPositionAtTick(ticked, 6_720)).toBe(2);
      expect(barPositionAtTick(ticked, 99_999)).toBe(3);
      expect(barPositionAtTick(timeline, 0)).toBe(-1);
      expect(barPositionAtScore(ticked, 1_999)).toBe(0);
      expect(barPositionAtScore(ticked, 2_000)).toBe(1);
      expect(barPositionAtScore(ticked, -500)).toBe(0);
    });

    it('converts ticks to score time inside a bar', () => {
      expect(tickToScoreMs(ticked, 0)).toBe(0);
      expect(tickToScoreMs(ticked, 1_920)).toBe(1_000);
      expect(tickToScoreMs(ticked, 6_720)).toBe(3_500);
    });

    it('orders and clamps loops', () => {
      expect(normalizeLoop(ticked, 3, 1)).toEqual({ from: 1, to: 3 });
      expect(normalizeLoop(ticked, -2, 9)).toEqual({ from: 0, to: 3 });
      expect(normalizeLoop({ ...ticked, bars: [] }, 0, 1)).toBe(null);
    });

    it('converts loops to alphaTab tick ranges and back', () => {
      const range = loopTicks(ticked, { from: 1, to: 2 })!;
      expect(range).toEqual({ startTick: 3_840, endTick: 9_550 });
      expect(loopFromTicks(ticked, range.startTick, range.endTick)).toEqual({ from: 1, to: 2 });
      expect(loopFromTicks(ticked, 5_000, 1_000)).toEqual({ from: 0, to: 1 });
      expect(loopTicks(timeline, { from: 0, to: 1 })).toBe(null);
    });

    it('maps loops to media time', () => {
      expect(loopMediaRange(ticked, slow, { from: 1, to: 2 })).toEqual({
        startMs: 1_000 + 4_000,
        endMs: 1_000 + 5_000 * 2,
      });
      expect(loopMediaRange(ticked, slow, { from: 7, to: 9 })).toBe(null);
    });

    it('counts in one bar of the target bar in recording time', () => {
      // Bar 2 is 3/4 and lasts 3 s in the recording, starting at 5 s.
      expect(countInClicks(ticked, slow, 1)).toEqual([
        { mediaMs: 2_000, accent: true },
        { mediaMs: 3_000, accent: false },
        { mediaMs: 4_000, accent: false },
      ]);
      // Before bar 1 the clicks may lie before the start of the recording.
      expect(countInClicks(ticked, slow, 0).map((c) => c.mediaMs)).toEqual([
        -3_000, -2_000, -1_000, 0,
      ]);
      expect(countInClicks(ticked, slow, 9)).toEqual([]);
    });

    it('defaults to four clicks without a time signature', () => {
      expect(
        countInClicks(timeline, buildAnchors(timeline, { bpmOverride: null, startOffsetMs: 0 }), 2),
      ).toEqual([
        { mediaMs: 2_000, accent: true },
        { mediaMs: 2_500, accent: false },
        { mediaMs: 3_000, accent: false },
        { mediaMs: 3_500, accent: false },
      ]);
    });
  });

  it('builds a song settings key from track id and file name', () => {
    expect(songSettingsKey('abc123', 'creep.gp')).toBe('pocket.song.abc123::creep.gp');
  });
});
