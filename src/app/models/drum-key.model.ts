/** Where a technique symbol (e.g. the open hi-hat circle) sits relative to the note. */
export enum TechniquePlacement {
  Above = 'above',
  Inside = 'inside',
  Below = 'below',
}

export enum MarkingKind {
  Ghost = 'ghost',
  Accent = 'accent',
  HeavyAccent = 'heavy-accent',
  Staccato = 'staccato',
  Roll = 'roll',
  Grace = 'grace',
}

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

export interface MarkingEntry {
  kind: MarkingKind;
  name: string;
  description: string;
  /** How many notes (or beats, for rolls and grace notes) carry the marking. */
  count: number;
  /** The instruments it is used on, in staff order. */
  instruments: string[];
}
