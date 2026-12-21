import {
  Anchor,
  buildAnchors,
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
      const anchors = buildAnchors({ ...timeline, scoreEndMs: 0 }, { bpmOverride: null, startOffsetMs: 0 });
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
      const single = buildAnchors({ ...timeline, scoreEndMs: 0 }, { bpmOverride: null, startOffsetMs: 500 });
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

  it('builds a song settings key from track id and file name', () => {
    expect(songSettingsKey('abc123', 'creep.gp')).toBe('pocket.song.abc123::creep.gp');
  });
});
