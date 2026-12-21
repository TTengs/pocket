import { Component, computed, inject, output } from '@angular/core';
import { AlphaTabService } from './alphatab.service';
import { DrumKeyEntry, ledgerLines, MarkingEntry } from './drum-key';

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
      <div class="body">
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
                  <line
                    x1="2"
                    [attr.x2]="row.width - 2"
                    [attr.y1]="y"
                    [attr.y2]="y"
                    class="staff"
                  />
                }
                @for (y of row.ledgers; track $index) {
                  <line
                    [attr.x1]="center - 10"
                    [attr.x2]="center + 10"
                    [attr.y1]="y"
                    [attr.y2]="y"
                  />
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
        @if (markings().length) {
          <h3>Markings</h3>
          <ul class="markings">
            @for (m of markings(); track m.kind) {
              <li>
                <svg
                  [attr.width]="width"
                  [attr.height]="marking.height"
                  [attr.viewBox]="'0 0 ' + width + ' ' + marking.height"
                  aria-hidden="true"
                >
                  @for (y of marking.staff; track $index) {
                    <line x1="2" [attr.x2]="width - 2" [attr.y1]="y" [attr.y2]="y" class="staff" />
                  }
                  @switch (m.kind) {
                    @case ('ghost') {
                      <text [attr.x]="center - 9" [attr.y]="marking.noteY">
                        {{ glyph.parenLeft }}
                      </text>
                      <text [attr.x]="center" [attr.y]="marking.noteY">{{ glyph.head }}</text>
                      <text [attr.x]="center + 9" [attr.y]="marking.noteY">
                        {{ glyph.parenRight }}
                      </text>
                    }
                    @case ('roll') {
                      <text [attr.x]="center" [attr.y]="marking.noteY">{{ glyph.head }}</text>
                      <line
                        class="stem"
                        [attr.x1]="center + 4.2"
                        [attr.x2]="center + 4.2"
                        [attr.y1]="marking.noteY - 1"
                        [attr.y2]="marking.stemTop"
                      />
                      <text [attr.x]="center + 4.2" [attr.y]="marking.rollY">{{ glyph.roll }}</text>
                    }
                    @case ('grace') {
                      <text class="grace" [attr.x]="center - 9" [attr.y]="marking.noteY">
                        {{ glyph.grace }}
                      </text>
                      <text [attr.x]="center + 6" [attr.y]="marking.noteY">{{ glyph.head }}</text>
                      <line
                        class="stem"
                        [attr.x1]="center + 10.2"
                        [attr.x2]="center + 10.2"
                        [attr.y1]="marking.noteY - 1"
                        [attr.y2]="marking.stemTop"
                      />
                    }
                    @default {
                      <text [attr.x]="center" [attr.y]="marking.noteY">{{ glyph.head }}</text>
                      <text [attr.x]="center" [attr.y]="marking.articY">
                        {{ articulation[m.kind] }}
                      </text>
                    }
                  }
                </svg>
                <div class="about">
                  <span class="name">{{ m.name }}</span>
                  <span class="desc">{{ m.description }}</span>
                  <span class="on">On: {{ m.instruments.join(', ') }}</span>
                </div>
                <span class="count" title="Times used in this track">{{ m.count }}</span>
              </li>
            }
          </ul>
        }
      </div>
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
  protected readonly markings = this.tab.drumMarkings;

  protected readonly width = WIDTH;
  protected readonly marking = MARKING;
  protected readonly glyph = {
    head: '\u{E0A4}',
    parenLeft: '\u{E0F5}',
    parenRight: '\u{E0F6}',
    roll: '\u{E222}',
    grace: '\u{E560}',
  };
  protected readonly articulation: Partial<Record<MarkingEntry['kind'], string>> = {
    accent: '\u{E4A0}',
    'heavy-accent': '\u{E4AC}',
    staccato: '\u{E4A2}',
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
