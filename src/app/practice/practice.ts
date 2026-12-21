import { Component, DestroyRef, computed, inject, signal, viewChild } from '@angular/core';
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
  host: {
    '(document:keydown)': 'onKeydown($event)',
    '(document:keyup)': 'onKeyup($event)',
  },
})
export class PracticeComponent {
  protected readonly auth = inject(SpotifyAuthService);
  protected readonly player = inject(SpotifyPlayerService);
  protected readonly tab = inject(AlphaTabService);
  protected readonly sync = inject(SyncService);
  private readonly syncPanel = viewChild(SyncPanelComponent);

  protected readonly samples = SAMPLE_TABS;
  protected readonly now = signal(performance.now());
  protected readonly position = computed(() => {
    this.now();
    return formatMs(this.player.positionNow(), false);
  });
  protected readonly volumePercent = computed(() => Math.round(this.player.volume() * 100));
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
    void this.player.seek(
      mediaToReported(this.sync.startOffsetMs() - PREROLL_MS, this.sync.latencyMs()),
    );
  }

  protected onVolume(value: string): void {
    void this.player.setVolume(Number(value) / 100);
  }

  /**
   * Keyboard shortcuts: Space play/pause, ←/→ seek 5 s, Home to start, B pin the nearest bar,
   * T tap a downbeat, Z undo the last tap.
   */
  protected onKeydown(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey || isEditable(event.target)) {
      return;
    }
    const hasTrack = this.player.track() !== null;
    switch (event.code) {
      case 'Space':
        // Also stops the page from scrolling and a focused button from being "clicked".
        event.preventDefault();
        if (hasTrack && !event.repeat) {
          void this.player.togglePlay();
        }
        break;
      case 'ArrowLeft':
      case 'ArrowRight':
        if (hasTrack && !isRange(event.target)) {
          event.preventDefault();
          this.seekBy(event.code === 'ArrowLeft' ? -5_000 : 5_000);
        }
        break;
      case 'Home':
        if (hasTrack) {
          event.preventDefault();
          this.toStart();
        }
        break;
      case 'KeyB':
        if (hasTrack && !event.repeat) {
          this.sync.addSyncPointAtCurrent();
        }
        break;
      case 'KeyT':
        if (hasTrack && !event.repeat) {
          const panel = this.syncPanel();
          if (panel) {
            panel.tapAt(event.timeStamp);
          } else {
            this.sync.tap(event.timeStamp);
          }
        }
        break;
      case 'KeyZ':
        if (!event.repeat) {
          this.sync.undoTap();
        }
        break;
    }
  }

  protected onKeyup(event: KeyboardEvent): void {
    // Buttons activate on Space keyup; the keydown handler already toggled playback.
    if (event.code === 'Space' && !isEditable(event.target)) {
      event.preventDefault();
    }
  }

  protected logout(): void {
    this.player.disconnect();
    this.auth.logout();
  }
}

/** Elements where keys must keep their normal meaning (typing, choosing an option). */
function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  if (
    target.isContentEditable ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  ) {
    return true;
  }
  return (
    target instanceof HTMLInputElement &&
    !['range', 'checkbox', 'radio', 'button'].includes(target.type)
  );
}

function isRange(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement && target.type === 'range';
}
