import { Component, computed, inject, output } from '@angular/core';
import { DrumKeyEntry, MarkingKind, TechniquePlacement } from '../../../models/drum-key.model';
import { AlphaTabService } from '../../../services/alphatab.service';
import { ledgerLines } from '../../../utils/drum-key';

/** Half a staff space in px; SMuFL fonts are sized so that one em is four staff spaces. */
const HALF = 4;
const PAD = 6;
const WIDTH = 52;
const CENTER = WIDTH / 2;

interface KeyRow {
  entry: DrumKeyEntry;
  width: number;
  height: number;
  staff: number[];
  ledgers: number[];
  noteY: number;
  techniqueY: number;
}

/**
 * The cheat sheet for the drum notation: every instrument the selected track uses, drawn on a
 * mini staff with the same font and positions as the tab.
 */
@Component({
  selector: 'app-drum-key-panel',
  templateUrl: './drum-key-panel.component.html',
  styleUrl: './drum-key-panel.component.scss',
})
export class DrumKeyPanelComponent {
  private readonly alphaTabService = inject(AlphaTabService);

  public readonly closed = output<void>();

  protected readonly center = CENTER;
  protected readonly rows = computed(() => this.alphaTabService.drumKey().map(toRow));
  protected readonly markings = this.alphaTabService.drumMarkings;
  protected readonly MarkingKind = MarkingKind;

  protected readonly width = WIDTH;
  protected readonly marking = MARKING;
  protected readonly glyph = {
    head: '\u{E0A4}',
    parenLeft: '\u{E0F5}',
    parenRight: '\u{E0F6}',
    roll: '\u{E222}',
    grace: '\u{E560}',
  };
  protected readonly articulation: Partial<Record<MarkingKind, string>> = {
    [MarkingKind.Accent]: '\u{E4A0}',
    [MarkingKind.HeavyAccent]: '\u{E4AC}',
    [MarkingKind.Staccato]: '\u{E4A2}',
  };
}

/** Geometry of the marking examples: a snare note with room above the staff for symbols. */
const MARKING = (() => {
  const top = -6;
  const y = (l: number) => PAD + (l - top) * HALF;
  return {
    height: y(10) + PAD,
    staff: [0, 2, 4, 6, 8].map(y),
    noteY: y(3),
    articY: y(-1.5),
    stemTop: y(-4),
    rollY: y(-1),
  };
})();

function toRow(entry: DrumKeyEntry): KeyRow {
  const line = entry.staffLine;
  const above = entry.technique !== null && entry.techniquePlacement === TechniquePlacement.Above;
  const below = entry.technique !== null && entry.techniquePlacement === TechniquePlacement.Below;
  const techniqueLine = above ? Math.min(-3, line - 4) : below ? Math.max(11, line + 4) : line;
  const top = Math.min(-2, line - 2, techniqueLine - 3);
  const bottom = Math.max(10, line + 2, techniqueLine + 1);
  const y = (l: number) => PAD + (l - top) * HALF;
  return {
    entry,
    width: WIDTH,
    height: y(bottom) + PAD,
    staff: [0, 2, 4, 6, 8].map(y),
    ledgers: ledgerLines(line).map(y),
    noteY: y(line),
    techniqueY: y(techniqueLine),
  };
}
