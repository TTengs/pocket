import { Component, computed, inject } from '@angular/core';
import { SpotifyPlayerService } from '../spotify/spotify-player.service';
import { AlphaTabService } from '../tab/alphatab.service';
import { MAX_SPEED, MIN_SPEED, PlaybackMode, PlaybackService } from './playback.service';

/** Practice controls: Spotify or slowed-down synth playback, count-in and looping bars. */
@Component({
  selector: 'app-practice-panel',
  template: `
    <section>
      <h3>Playback</h3>
      <div class="segmented" role="radiogroup" aria-label="Playback source">
        @for (m of modes; track m.value) {
          <button
            type="button"
            role="radio"
            [attr.aria-checked]="playback.mode() === m.value"
            [class.active]="playback.mode() === m.value"
            [disabled]="!tab.timeline()"
            [title]="m.title"
            (click)="setMode(m.value)"
          >
            {{ m.label }}
          </button>
        }
      </div>
      @if (playback.mode() === 'synth') {
        <label class="row">
          <span>Speed</span>
          <output>{{ speedPercent() }}% · {{ playback.synthBpm() ?? '–' }} BPM</output>
        </label>
        <input
          type="range"
          class="wide"
          aria-label="Speed"
          [min]="minSpeed"
          [max]="maxSpeed"
          step="5"
          [value]="speedPercent()"
          (input)="playback.setSpeed(+$any($event.target).value / 100)"
        />
        <div class="nudge">
          @for (p of speedPresets; track p) {
            <button
              type="button"
              [class.active]="speedPercent() === p"
              (click)="playback.setSpeed(p / 100)"
            >
              {{ p }}%
            </button>
          }
        </div>
        <label class="check">
          <input
            type="checkbox"
            [checked]="playback.metronome()"
            (change)="playback.metronome.set($any($event.target).checked)"
          />
          Metronome
        </label>
        <label class="check">
          <input
            type="checkbox"
            [checked]="playback.muteDrums()"
            (change)="playback.muteDrums.set($any($event.target).checked)"
          />
          Mute drums (play along)
        </label>
        @if (!tab.playerReady()) {
          <p class="hint">Loading sounds…</p>
        }
      } @else {
        <p class="hint">
          Spotify can't change speed: switch to the synth to practise slower with the tab's own
          sounds.
        </p>
      }
      <label class="check">
        <input
          type="checkbox"
          [checked]="playback.countIn()"
          (change)="playback.countIn.set($any($event.target).checked)"
        />
        Count-in (one bar)
      </label>
    </section>

    <section>
      <h3>Loop</h3>
      <div class="loop">
        <label>
          <span>From bar</span>
          <input
            #from
            type="number"
            min="1"
            step="1"
            [value]="playback.loopBars()?.from ?? ''"
            (keydown.enter)="loopBars(from.value, to.value)"
          />
        </label>
        <label>
          <span>To bar</span>
          <input
            #to
            type="number"
            min="1"
            step="1"
            [value]="playback.loopBars()?.to ?? ''"
            (keydown.enter)="loopBars(from.value, to.value)"
          />
        </label>
        <button type="button" [disabled]="!tab.timeline()" (click)="loopBars(from.value, to.value)">
          Set
        </button>
      </div>
      <div class="buttons">
        <button
          type="button"
          [disabled]="!tab.timeline()"
          title="Loop the bar under the cursor (L)"
          (click)="playback.loopCurrentBar()"
        >
          Loop current bar
        </button>
        <button type="button" [disabled]="!playback.loop()" (click)="playback.clearLoop()">
          Clear
        </button>
      </div>
      <p class="hint">
        @if (playback.loopBars(); as bars) {
          Looping bar{{ bars.from === bars.to ? '' : 's' }}
          <strong>{{ bars.from }}{{ bars.from === bars.to ? '' : '–' + bars.to }}</strong
          >.
        }
        Drag over bars in the tab to loop them; click outside the loop to end it.
      </p>
    </section>
  `,
  styleUrls: ['../sync/sync-panel.scss', './practice-panel.scss'],
})
export class PracticePanelComponent {
  protected readonly playback = inject(PlaybackService);
  protected readonly tab = inject(AlphaTabService);
  protected readonly player = inject(SpotifyPlayerService);

  protected readonly minSpeed = MIN_SPEED * 100;
  protected readonly maxSpeed = MAX_SPEED * 100;
  protected readonly speedPresets = [50, 75, 90, 100];
  protected readonly modes: { value: PlaybackMode; label: string; title: string }[] = [
    { value: 'spotify', label: 'Spotify', title: 'Play the recording on Spotify' },
    { value: 'synth', label: 'Synth (speed)', title: "Play the tab's own sounds, at any speed" },
  ];
  protected readonly speedPercent = computed(() => Math.round(this.playback.speed() * 100));

  protected setMode(mode: PlaybackMode): void {
    this.playback.setMode(mode);
  }

  protected loopBars(from: string, to: string): void {
    const a = Number(from);
    const b = to === '' ? a : Number(to);
    this.playback.loopBarNumbers(a, b);
  }
}
