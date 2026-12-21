import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { SpotifyAuthService } from '../spotify/spotify-auth.service';
import { SpotifyPlayerService } from '../spotify/spotify-player.service';
import { TrackSearchComponent } from '../spotify/track-search';
import { SyncPanelComponent } from '../sync/sync-panel';
import { SyncService } from '../sync/sync.service';
import { mediaToReported } from '../sync/timing';
import { AlphaTabService, SAMPLE_TABS } from '../tab/alphatab.service';
import { TabViewComponent } from '../tab/tab-view';
import { formatMs } from '../util/format';

/** How much playback before bar 1 the "to start" button leaves. */
const PREROLL_MS = 2_000;

@Component({
  selector: 'app-practice',
  imports: [TabViewComponent, SyncPanelComponent, TrackSearchComponent],
  templateUrl: './practice.html',
  styleUrl: './practice.scss',
})
export class PracticeComponent {
  protected readonly auth = inject(SpotifyAuthService);
  protected readonly player = inject(SpotifyPlayerService);
  protected readonly tab = inject(AlphaTabService);
  protected readonly sync = inject(SyncService);

  protected readonly samples = SAMPLE_TABS;
  protected readonly now = signal(performance.now());
  protected readonly position = computed(() => {
    this.now();
    return formatMs(this.player.positionNow(), false);
  });
  protected readonly duration = computed(() => formatMs(this.player.durationMs(), false));

  constructor() {
    const timer = setInterval(() => this.now.set(performance.now()), 250);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected onFilePicked(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (file) {
      void this.tab.loadFile(file);
    }
    input.value = '';
  }

  protected onSamplePicked(event: Event): void {
    const select = event.target as HTMLSelectElement;
    const sample = this.samples.find((s) => s.url === select.value);
    if (sample) {
      void this.tab.loadUrl(sample.url, sample.name);
    }
    select.value = '';
  }

  protected onTrackPicked(event: Event): void {
    this.tab.selectTrack(Number((event.target as HTMLSelectElement).value));
  }

  protected seekBy(deltaMs: number): void {
    void this.player.seek(this.player.positionNow() + deltaMs);
  }

  protected toStart(): void {
    void this.player.seek(mediaToReported(this.sync.startOffsetMs() - PREROLL_MS, this.sync.latencyMs()));
  }

  protected logout(): void {
    this.player.disconnect();
    this.auth.logout();
  }
}
