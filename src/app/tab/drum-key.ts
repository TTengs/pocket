/**
 * Builds the "drum key" (cheat sheet) for a percussion track: which instruments the track uses
 * and how each one is drawn. Kept free of alphaTab imports so it can be unit-tested with plain
 * objects that have the same shape as alphaTab's model.
 */

/** The parts of alphaTab's `InstrumentArticulation` the key needs. */
export interface ArticulationLike {
  id: number;
  elementType: string;
  /** Staff position in half spaces: 0 is the top line, 8 the bottom line, negative is above. */
  staffLine: number;
  outputMidiNumber: number;
  /** A SMuFL code point (alphaTab's `MusicFontSymbol`), -1 when unset. */
  noteHeadDefault: number;
  techniqueSymbol: number;
  /** alphaTab's `TechniqueSymbolPlacement`: 0 above, 1 inside, 2 below, 3 outside. */
  techniqueSymbolPlacement: number;
}

export interface NoteLike {
  percussionArticulation: number;
  isGhost?: boolean;
  /** alphaTab's `AccentuationType`: 0 none, 1 accent, 2 heavy accent, 3 tenuto. */
  accentuated?: number;
  isStaccato?: boolean;
}

export interface BeatLike {
  notes: NoteLike[];
  /** alphaTab's `GraceType`: 0 none, anything else is a grace note (flam, drag). */
  graceType?: number;
  tremoloPicking?: unknown;
}

export interface PercussionTrackLike {
  percussionArticulations: ArticulationLike[];
  staves: { bars: { voices: { beats: BeatLike[] }[] }[] }[];
}

export type TechniquePlacement = 'above' | 'inside' | 'below';

export interface DrumKeyEntry {
  /** The value of `note.percussionArticulation` this entry stands for. */
  articulation: number;
  name: string;
  staffLine: number;
  noteHead: string;
  technique: string | null;
  techniquePlacement: TechniquePlacement;
  /** How many notes in the track use it. */
  count: number;
}

/** SMuFL code points used below. */
const HEAD_BLACK = 0xe0a4;
const HEAD_X = 0xe0a9;
const HEAD_CIRCLE_X = 0xe0b3;
const HEAD_DIAMOND = 0xe0db;
const HEAD_HALF_OPEN_X = 0xe0f7;
const HEAD_CRASH = 0xe0f8;
const HEAD_CHINA = 0xe0f9;
const EDGE_OF_CYMBAL = 0xe729;
const STACCATO_ABOVE = 0xe4a2;

/**
 * Readable names keyed by Guitar Pro articulation id (mostly the General MIDI drum number,
 * with ids above 90 for extra articulations such as rim shot or choke).
 */
const NAMES: Record<number, string> = {
  35: 'Kick (acoustic)',
  36: 'Kick',
  37: 'Snare (side stick)',
  38: 'Snare',
  40: 'Snare (electric)',
  41: 'Floor tom (very low)',
  42: 'Hi-hat (closed)',
  43: 'Floor tom',
  44: 'Hi-hat (foot)',
  45: 'Low tom',
  46: 'Hi-hat (open)',
  47: 'Mid tom',
  48: 'High tom',
  50: 'High tom (very high)',
  49: 'Crash (high)',
  51: 'Ride (middle)',
  52: 'China',
  53: 'Ride (bell)',
  54: 'Tambourine',
  55: 'Splash',
  56: 'Cowbell',
  57: 'Crash (medium)',
  91: 'Snare (rim shot)',
  92: 'Hi-hat (half open)',
  93: 'Ride (edge)',
  94: 'Ride (choke)',
  95: 'Splash (choke)',
  96: 'China (choke)',
  97: 'Crash high (choke)',
  98: 'Crash medium (choke)',
};

/**
 * The common drum kit articulations, used when a track has no articulation list of its own
 * (older Guitar Pro formats), in which case alphaTab treats the note value as the id.
 */
const DEFAULTS: ArticulationLike[] = [
  [38, 'Snare', 3, 38, HEAD_BLACK],
  [37, 'Snare', 3, 37, HEAD_X],
  [91, 'Snare', 3, 38, HEAD_DIAMOND],
  [42, 'Charley', -1, 42, HEAD_X],
  [92, 'Charley', -1, 46, HEAD_HALF_OPEN_X],
  [46, 'Charley', -1, 46, HEAD_CIRCLE_X],
  [44, 'Charley', 9, 44, HEAD_X],
  [35, 'Acoustic Kick Drum', 8, 35, HEAD_BLACK],
  [36, 'Kick Drum', 7, 36, HEAD_BLACK],
  [50, 'Tom Very High', 1, 50, HEAD_BLACK],
  [48, 'Tom High', 2, 48, HEAD_BLACK],
  [47, 'Tom Medium', 4, 47, HEAD_BLACK],
  [45, 'Tom Low', 5, 45, HEAD_BLACK],
  [43, 'Tom Very Low', 6, 43, HEAD_BLACK],
  [93, 'Ride', 0, 51, HEAD_X, EDGE_OF_CYMBAL, 0],
  [51, 'Ride', 0, 51, HEAD_X],
  [53, 'Ride', 0, 53, HEAD_DIAMOND],
  [94, 'Ride', 0, 51, HEAD_X, STACCATO_ABOVE, 3],
  [55, 'Splash', -2, 55, HEAD_X],
  [95, 'Splash', -2, 55, HEAD_X, STACCATO_ABOVE, 3],
  [52, 'China', -3, 52, HEAD_CHINA],
  [96, 'China', -3, 52, HEAD_CHINA],
  [49, 'Crash High', -2, 49, HEAD_CRASH],
  [97, 'Crash High', -2, 49, HEAD_CRASH, STACCATO_ABOVE, 3],
  [57, 'Crash Medium', -1, 57, HEAD_CRASH],
  [98, 'Crash Medium', -1, 57, HEAD_CRASH, STACCATO_ABOVE, 3],
].map(
  ([id, elementType, staffLine, outputMidiNumber, noteHeadDefault, techniqueSymbol = -1, p = 1]) =>
    ({
      id,
      elementType,
      staffLine,
      outputMidiNumber,
      noteHeadDefault,
      techniqueSymbol,
      techniqueSymbolPlacement: p,
    }) as ArticulationLike,
);
const DEFAULTS_BY_ID = new Map(DEFAULTS.map((a) => [a.id, a]));

/** Resolves a note's `percussionArticulation` the same way alphaTab's renderer does. */
export function resolveArticulation(
  track: PercussionTrackLike,
  index: number,
): ArticulationLike | null {
  if (index < 0) {
    return null;
  }
  return track.percussionArticulations[index] ?? DEFAULTS_BY_ID.get(index) ?? null;
}

export function articulationName(a: ArticulationLike): string {
  return NAMES[a.id] ?? (`${a.elementType} (${a.outputMidiNumber})`.trim() || 'Unknown');
}

/** The articulations used in the track, ordered top to bottom as on the staff. */
export function buildDrumKey(track: PercussionTrackLike): DrumKeyEntry[] {
  const counts = new Map<number, number>();
  for (const beat of beatsOf(track)) {
    for (const note of beat.notes) {
      counts.set(note.percussionArticulation, (counts.get(note.percussionArticulation) ?? 0) + 1);
    }
  }
  const entries: DrumKeyEntry[] = [];
  for (const [index, count] of counts) {
    const a = resolveArticulation(track, index);
    if (!a) {
      continue;
    }
    entries.push({
      articulation: index,
      name: articulationName(a),
      staffLine: a.staffLine,
      noteHead: glyph(a.noteHeadDefault) ?? glyph(HEAD_BLACK)!,
      technique: glyph(a.techniqueSymbol),
      techniquePlacement: placement(a.techniqueSymbolPlacement),
      count,
    });
  }
  return entries.sort((x, y) => x.staffLine - y.staffLine || x.name.localeCompare(y.name));
}

export type MarkingKind = 'ghost' | 'accent' | 'heavy-accent' | 'staccato' | 'roll' | 'grace';

export interface MarkingEntry {
  kind: MarkingKind;
  name: string;
  description: string;
  /** How many notes (or beats, for rolls and grace notes) carry the marking. */
  count: number;
  /** The instruments it is used on, in staff order. */
  instruments: string[];
}

const MARKINGS: { kind: MarkingKind; name: string; description: string }[] = [
  { kind: 'ghost', name: 'Ghost note', description: 'In brackets: play it very softly.' },
  {
    kind: 'accent',
    name: 'Accent',
    description:
      'Play it louder. It sits above the beat, so it can belong to a lower drum on that beat.',
  },
  {
    kind: 'heavy-accent',
    name: 'Heavy accent',
    description: 'Play it as hard as you can. Also placed above the beat.',
  },
  {
    kind: 'staccato',
    name: 'Staccato / choke',
    description: 'Short: stop the sound right away, e.g. grab the cymbal.',
  },
  {
    kind: 'roll',
    name: 'Roll',
    description:
      'Slashes through the stem: fill the note with fast strokes (more slashes, faster).',
  },
  {
    kind: 'grace',
    name: 'Flam / grace note',
    description: 'A small note just before the main hit, played softly with the other hand.',
  },
];

/** The note and beat markings (ghost notes, accents, …) used in the track. */
export function buildMarkings(track: PercussionTrackLike): MarkingEntry[] {
  const found = new Map<MarkingKind, { count: number; lines: Map<string, number> }>();
  const add = (kind: MarkingKind, notes: NoteLike[], count = notes.length) => {
    const entry = found.get(kind) ?? { count: 0, lines: new Map<string, number>() };
    entry.count += count;
    for (const note of notes) {
      const a = resolveArticulation(track, note.percussionArticulation);
      if (a) {
        entry.lines.set(articulationName(a), a.staffLine);
      }
    }
    found.set(kind, entry);
  };
  for (const beat of beatsOf(track)) {
    for (const note of beat.notes) {
      if (note.isGhost) add('ghost', [note]);
      if (note.accentuated === 1) add('accent', [note]);
      if (note.accentuated === 2) add('heavy-accent', [note]);
      if (note.isStaccato) add('staccato', [note]);
    }
    if (beat.notes.length && beat.tremoloPicking) add('roll', beat.notes, 1);
    if (beat.notes.length && beat.graceType) add('grace', beat.notes, 1);
  }
  return MARKINGS.flatMap((m) => {
    const entry = found.get(m.kind);
    if (!entry) {
      return [];
    }
    const instruments = [...entry.lines]
      .sort(([a, x], [b, y]) => x - y || a.localeCompare(b))
      .map(([name]) => name);
    return [{ ...m, count: entry.count, instruments }];
  });
}

function* beatsOf(track: PercussionTrackLike): Iterable<BeatLike> {
  for (const staff of track.staves) {
    for (const bar of staff.bars) {
      for (const voice of bar.voices) {
        yield* voice.beats;
      }
    }
  }
}

/**
 * The ledger lines needed for a note on `staffLine` (same half-space units, 0 to 8 being the
 * five staff lines).
 */
export function ledgerLines(staffLine: number): number[] {
  const lines: number[] = [];
  for (let l = -2; l >= staffLine; l -= 2) {
    lines.push(l);
  }
  for (let l = 10; l <= staffLine; l += 2) {
    lines.push(l);
  }
  return lines;
}

function glyph(codePoint: number): string | null {
  return codePoint > 0 ? String.fromCodePoint(codePoint) : null;
}

function placement(value: number): TechniquePlacement {
  switch (value) {
    case 1:
      return 'inside';
    case 2:
      return 'below';
    default:
      return 'above';
  }
}
