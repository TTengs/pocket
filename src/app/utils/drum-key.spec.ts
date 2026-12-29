import {
  ArticulationLike,
  BeatLike,
  buildDrumKey,
  buildMarkings,
  ledgerLines,
  PercussionTrackLike,
} from './drum-key';
import { MarkingKind, TechniquePlacement } from '../models/drum-key.model';

function art(
  id: number,
  elementType: string,
  staffLine: number,
  extra: Partial<ArticulationLike> = {},
) {
  return {
    id,
    elementType,
    staffLine,
    outputMidiNumber: id,
    noteHeadDefault: 0xe0a4,
    techniqueSymbol: -1,
    techniqueSymbolPlacement: 1,
    ...extra,
  } satisfies ArticulationLike;
}

function track(articulations: ArticulationLike[], notes: number[][]): PercussionTrackLike {
  return {
    percussionArticulations: articulations,
    staves: [
      {
        bars: [
          {
            voices: [
              {
                beats: notes.map((beat) => ({
                  notes: beat.map((percussionArticulation) => ({ percussionArticulation })),
                })),
              },
            ],
          },
        ],
      },
    ],
  };
}

describe('buildDrumKey', () => {
  it('lists only the used articulations, top to bottom, with counts and names', () => {
    const arts = [
      art(38, 'Snare', 3),
      art(41, 'Unused', 5),
      art(42, 'Charley', -1, { noteHeadDefault: 0xe0a9 }),
      art(36, 'Kick Drum', 7),
      art(93, 'Ride', 0, {
        noteHeadDefault: 0xe0a9,
        techniqueSymbol: 0xe729,
        techniqueSymbolPlacement: 0,
      }),
    ];
    const key = buildDrumKey(track(arts, [[2, 3], [2], [2, 0], [4]]));

    expect(key.map((e) => [e.articulation, e.name, e.count])).toEqual([
      [2, 'Hi-hat (closed)', 3],
      [4, 'Ride (edge)', 1],
      [0, 'Snare', 1],
      [3, 'Kick', 1],
    ]);
    expect(key[0].noteHead).toBe('\uE0A9');
    expect(key[1].technique).toBe('\uE729');
    expect(key[1].techniquePlacement).toBe(TechniquePlacement.Above);
    expect(key[2].technique).toBeNull();
  });

  it('falls back to the default kit when the track has no articulation list', () => {
    const key = buildDrumKey(track([], [[42, 36], [46], [999]]));
    expect(key.map((e) => [e.name, e.staffLine])).toEqual([
      ['Hi-hat (closed)', -1],
      ['Hi-hat (open)', -1],
      ['Kick', 7],
    ]);
    expect(key[1].noteHead).toBe('\uE0B3');
  });

  it('names unknown articulations after their element type and MIDI note', () => {
    const key = buildDrumKey(track([art(70, 'Maraca', -12)], [[0]]));
    expect(key[0].name).toBe('Maraca (70)');
  });
});

describe('buildMarkings', () => {
  const kit = [
    art(57, 'Crash Medium', -1, { noteHeadDefault: 0xe0f8 }),
    art(38, 'Snare', 3),
    art(36, 'Kick Drum', 7),
  ];
  const withBeats = (beats: BeatLike[]): PercussionTrackLike => ({
    percussionArticulations: kit,
    staves: [{ bars: [{ voices: [{ beats }] }] }],
  });

  it('lists the used markings in a fixed order with counts and instruments', () => {
    const marks = buildMarkings(
      withBeats([
        { notes: [{ percussionArticulation: 2, accentuated: 1 }, { percussionArticulation: 0 }] },
        { notes: [{ percussionArticulation: 1, isGhost: true }] },
        { notes: [{ percussionArticulation: 0, isGhost: true }] },
        { notes: [{ percussionArticulation: 0, isGhost: true }] },
        { notes: [{ percussionArticulation: 1, accentuated: 2 }] },
      ]),
    );
    expect(marks.map((m) => [m.kind, m.count, m.instruments])).toEqual([
      [MarkingKind.Ghost, 3, ['Crash (medium)', 'Snare']],
      [MarkingKind.Accent, 1, ['Kick']],
      [MarkingKind.HeavyAccent, 1, ['Snare']],
    ]);
  });

  it('counts rolls and grace notes per beat', () => {
    const marks = buildMarkings(
      withBeats([
        {
          tremoloPicking: {},
          notes: [{ percussionArticulation: 1 }, { percussionArticulation: 2 }],
        },
        { graceType: 2, notes: [{ percussionArticulation: 1 }] },
        { graceType: 0, notes: [{ percussionArticulation: 1, isStaccato: true }] },
      ]),
    );
    expect(marks.map((m) => [m.kind, m.count, m.instruments])).toEqual([
      [MarkingKind.Staccato, 1, ['Snare']],
      [MarkingKind.Roll, 1, ['Snare', 'Kick']],
      [MarkingKind.Grace, 1, ['Snare']],
    ]);
  });

  it('is empty for a track without markings', () => {
    expect(buildMarkings(withBeats([{ notes: [{ percussionArticulation: 1 }] }]))).toEqual([]);
  });
});

describe('ledgerLines', () => {
  it('needs none inside the staff or just outside it', () => {
    expect(ledgerLines(-1)).toEqual([]);
    expect(ledgerLines(4)).toEqual([]);
    expect(ledgerLines(9)).toEqual([]);
  });

  it('adds lines above and below the staff', () => {
    expect(ledgerLines(-2)).toEqual([-2]);
    expect(ledgerLines(-5)).toEqual([-2, -4]);
    expect(ledgerLines(12)).toEqual([10, 12]);
  });
});
