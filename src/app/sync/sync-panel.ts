import { Component, computed, inject, signal } from '@angular/core';
import { SpotifyPlayerService } from '../spotify/spotify-player.service';
import { AlphaTabService } from '../tab/alphatab.service';
import { formatMs } from '../util/format';
import { SyncService } from './sync.service';
import {
  BarSyncPoint,
  LATENCY_MAX_MS,
  LATENCY_MIN_MS,
  MAX_BPM,
  MIN_BPM,
  mediaToReported,
} from './timing';

const PREROLL_MS = 2_000;

/** Controls for the timing model: BPM override, start offset, bar sync points and latency. */
@Component({
  selector: 'app-sync-panel',
  template: `
    <section>
      <h3>Tempo</h3>
      <label class="row">
        <span>BPM</span>
        <input
          type="number"
          step="0.1"
          [min]="minBpm"
          [max]="maxBpm"
          [placeholder]="sync.fileBpm() ?? '–'"
          [value]="sync.bpmOverride() ?? ''"
          (change)="onBpm($any($event.target).value)"
        />
      </label>
      <p class="hint">
        File tempo: <strong>{{ sync.fileBpm() ?? '–' }}</strong>
        @if (sync.bpmOverride() !== null) {
          · override active
          <button type="button" class="link" (click)="sync.setBpmOverride(null)">reset</button>
        }
      </p>
    </section>

    <section>
      <h3>Start offset</h3>
      <p class="hint">Where bar 1 begins in the recording.</p>
      <label class="row">
        <span>ms</span>
        <input
          type="number"
          step="1"
          [value]="sync.startOffsetMs()"
          (change)="sync.setStartOffset(+$any($event.target).value)"
        />
      </label>
      <div class="nudge">
        @for (d of nudges; track d) {
          <button type="button" (click)="sync.setStartOffset(sync.startOffsetMs() + d)">
            {{ d > 0 ? '+' : '' }}{{ d }}
          </button>
        }
      </div>
      <button
        type="button"
        class="primary wide"
        [disabled]="!player.track()"
        (click)="sync.setStartOffsetToCurrent()"
        title="Pause on the first beat of bar 1, then press this"
      >
        Set to current position
      </button>
    </section>

    <section>
      <h3>Bar sync points</h3>
      <p class="hint">
        If the band drifts from the tab, pause on the first beat of the bar where it went off and
        pin that bar. Bars before it keep their timing.
      </p>
      <label class="row">
        <span>Bar</span>
        <input
          type="number"
          min="1"
          step="1"
          [placeholder]="cursorBarNumber() ?? '–'"
          [value]="barInput() ?? ''"
          (change)="onBarInput($any($event.target).value)"
        />
      </label>
      <button
        type="button"
        class="primary wide"
        [disabled]="!player.track() || !tab.timeline()"
        (click)="pin()"
        title="Shortcut: B (pins the bar nearest to the cursor)"
      >
        Pin bar {{ barInput() ?? cursorBarNumber() ?? '' }} to current position
      </button>
      @if (sync.syncPointRows().length) {
        <ul class="points">
          @for (
            row of sync.syncPointRows();
            track row.point.barIndex + '.' + row.point.barOccurrence
          ) {
            <li [class.inactive]="!row.active">
              <span
                class="bar"
                [title]="
                  row.active ? '' : 'Ignored: conflicts with the start offset or another point'
                "
              >
                Bar {{ row.barNumber
                }}{{ row.repeated ? ' (' + (row.point.barOccurrence + 1) + '×)' : '' }}
              </span>
              <input
                type="number"
                step="10"
                aria-label="Time in ms"
                [value]="row.point.mediaMs"
                (change)="sync.setSyncPointTime(row.point, +$any($event.target).value)"
              />
              <button
                type="button"
                class="link"
                title="Play from 2 s before this bar"
                (click)="jumpTo(row.point)"
              >
                ▶
              </button>
              <button
                type="button"
                class="link"
                title="Remove"
                (click)="sync.removeSyncPoint(row.point)"
              >
                ✕
              </button>
              <span class="meta">
                {{ format(row.point.mediaMs)
                }}{{ row.bpmBefore ? ' · ' + row.bpmBefore.toFixed(1) + ' BPM before' : '' }}
              </span>
            </li>
          }
        </ul>
        <button type="button" class="link" (click)="sync.clearSyncPoints()">Clear all</button>
      }
    </section>

    <section>
      <h3>Latency</h3>
      <p class="hint">
        Global audio delay compensation (e.g. Bluetooth). Positive holds the cursor back.
      </p>
      <input
        type="range"
        class="wide"
        step="5"
        [min]="latencyMin"
        [max]="latencyMax"
        [value]="sync.latencyMs()"
        (input)="sync.setLatency(+$any($event.target).value)"
      />
      <div class="row">
        <span>{{ sync.latencyMs() }} ms</span>
        <button type="button" class="link" (click)="sync.setLatency(0)">reset</button>
      </div>
    </section>

    <section class="status">
      <h3>Status</h3>
      <dl>
        <dt>Tab</dt>
        <dd>{{ tab.fileName() ?? '–' }}</dd>
        <dt>Spotify</dt>
        <dd>{{ player.track()?.name ?? '–' }}</dd>
        <dt>Playing at</dt>
        <dd>{{ sync.effectiveBpm() ?? '–' }} BPM</dd>
        <dt>Tab ends at</dt>
        <dd>{{ tabEnd() }}</dd>
      </dl>
      @if (!sync.songKey()) {
        <p class="hint">Settings are saved per Spotify track + tab file once both are loaded.</p>
      }
    </section>
  `,
  styleUrl: './sync-panel.scss',
})
export class SyncPanelComponent {
  protected readonly sync = inject(SyncService);
  protected readonly player = inject(SpotifyPlayerService);
  protected readonly tab = inject(AlphaTabService);

  protected readonly minBpm = MIN_BPM;
  protected readonly maxBpm = MAX_BPM;
  protected readonly latencyMin = LATENCY_MIN_MS;
  protected readonly latencyMax = LATENCY_MAX_MS;
  protected readonly nudges = [-100, -10, 10, 100];

  protected readonly barInput = signal<number | null>(null);
  protected readonly cursorBarNumber = computed(() => {
    const bar = this.sync.cursorBar();
    return bar ? bar.barIndex + 1 : null;
  });
  protected readonly format = formatMs;

  protected readonly tabEnd = computed(() => {
    const end = this.sync.anchors().at(-1);
    return end ? formatMs(end.mediaMs) : '–';
  });

  protected onBarInput(value: string): void {
    const n = Number(value);
    this.barInput.set(value.trim() !== '' && Number.isInteger(n) && n >= 1 ? n : null);
  }

  protected pin(): void {
    if (this.sync.addSyncPointAtCurrent(this.barInput())) {
      this.barInput.set(null);
    }
  }

  protected jumpTo(point: BarSyncPoint): void {
    void this.player.seek(mediaToReported(point.mediaMs - PREROLL_MS, this.sync.latencyMs()));
  }

  protected onBpm(value: string): void {
    const bpm = value.trim() === '' ? null : Number(value);
    this.sync.setBpmOverride(bpm);
  }
}
