import { Component, computed, inject, output } from '@angular/core';
import { AlphaTabService } from './alphatab.service';
import { DrumKeyEntry, ledgerLines } from './drum-key';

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
  template: `
    <div class="head">
      <h2>Drum key</h2>
      <button type="button" class="link" title="Close (K)" (click)="closed.emit()">✕</button>
    </div>
    @if (rows().length) {
      <ul>
        @for (row of rows(); track row.entry.articulation) {
          <li>
            <svg
              [attr.width]="row.width"
              [attr.height]="row.height"
              [attr.viewBox]="'0 0 ' + row.width + ' ' + row.height"
              aria-hidden="true"
            >
              @for (y of row.staff; track $index) {
                <line x1="2" [attr.x2]="row.width - 2" [attr.y1]="y" [attr.y2]="y" class="staff" />
              }
              @for (y of row.ledgers; track $index) {
                <line [attr.x1]="center - 10" [attr.x2]="center + 10" [attr.y1]="y" [attr.y2]="y" />
              }
              <text [attr.x]="center" [attr.y]="row.noteY">{{ row.entry.noteHead }}</text>
              @if (row.entry.technique; as technique) {
                <text [attr.x]="center" [attr.y]="row.techniqueY">{{ technique }}</text>
              }
            </svg>
            <span class="name">{{ row.entry.name }}</span>
            <span class="count" title="Notes in this track">{{ row.entry.count }}</span>
          </li>
        }
      </ul>
    } @else {
      <p class="empty">Load a tab with a drum track to see its symbols.</p>
    }
  `,
  styleUrl: './drum-key-panel.scss',
})
export class DrumKeyPanelComponent {
  private readonly tab = inject(AlphaTabService);

  readonly closed = output<void>();

  protected readonly center = CENTER;
  protected readonly rows = computed(() => this.tab.drumKey().map(toRow));
}

function toRow(entry: DrumKeyEntry): KeyRow {
  const line = entry.staffLine;
  const above = entry.technique !== null && entry.techniquePlacement === 'above';
  const below = entry.technique !== null && entry.techniquePlacement === 'below';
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
