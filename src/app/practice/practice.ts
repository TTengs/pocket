import { DecimalPipe } from '@angular/common';
import { Component, DestroyRef, computed, inject, signal, viewChild } from '@angular/core';
import { SpotifyAuthService } from '../spotify/spotify-auth.service';
import { SpotifyPlayerService } from '../spotify/spotify-player.service';
import { TrackSearchComponent } from '../spotify/track-search';
import { SyncPanelComponent } from '../sync/sync-panel';
import { SyncService } from '../sync/sync.service';
import { AlphaTabService, SAMPLE_TABS } from '../tab/alphatab.service';
import { DrumKeyPanelComponent } from '../tab/drum-key-panel';
import { TabViewComponent } from '../tab/tab-view';
import { formatMs } from '../util/format';
import { PlaybackService } from './playback.service';
import { PracticePanelComponent } from './practice-panel';

@Component({
  selector: 'app-practice',
  imports: [
    DecimalPipe,
    TabViewComponent,
    SyncPanelComponent,
    TrackSearchComponent,
    PracticePanelComponent,
    DrumKeyPanelComponent,
  ],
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
  protected readonly playback = inject(PlaybackService);
  private readonly syncPanel = viewChild(SyncPanelComponent);

  protected readonly samples = SAMPLE_TABS;
  protected readonly showDrumKey = signal(false);
  protected readonly now = signal(performance.now());
  protected readonly position = computed(() => {
    this.now();
    return formatMs(this.playback.positionMs(), false);
  });
  protected readonly volumePercent = computed(() => Math.round(this.player.volume() * 100));
  protected readonly duration = computed(() => {
    this.now();
    this.player.durationMs();
    return formatMs(this.playback.durationMs(), false);
  });
  protected readonly showTransport = computed(
    () => this.playback.mode() === 'synth' || this.player.deviceId() !== null,
  );
  protected readonly spotifyMode = computed(() => this.playback.mode() === 'spotify');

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

  protected onVolume(value: string): void {
    this.playback.setVolume(Number(value) / 100);
  }

  /**
   * Keyboard shortcuts: Space play/pause, ←/→ seek 5 s, Home to start (or loop start), L loop the
   * current bar / end the loop, and in Spotify mode B pin the nearest bar, T tap a downbeat,
   * Z undo the last tap.
   */
  protected onKeydown(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey || isEditable(event.target)) {
      return;
    }
    const canPlay = this.playback.canPlay();
    const hasTrack = this.spotifyMode() && this.player.track() !== null;
    switch (event.code) {
      case 'Space':
        // Also stops the page from scrolling and a focused button from being "clicked".
        event.preventDefault();
        if (canPlay && !event.repeat) {
          this.playback.togglePlay();
        }
        break;
      case 'ArrowLeft':
      case 'ArrowRight':
        if (canPlay && !isRange(event.target)) {
          event.preventDefault();
          this.playback.seekBy(event.code === 'ArrowLeft' ? -5_000 : 5_000);
        }
        break;
      case 'Home':
        if (canPlay) {
          event.preventDefault();
          this.playback.toStart();
        }
        break;
      case 'KeyL':
        if (!event.repeat && this.tab.timeline()) {
          if (this.playback.loop()) {
            this.playback.clearLoop();
          } else {
            this.playback.loopCurrentBar();
          }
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
      case 'KeyK':
        if (!event.repeat) {
          this.showDrumKey.update((v) => !v);
        }
        break;
      case 'Escape':
        this.showDrumKey.set(false);
        break;
      case 'KeyZ':
        if (this.spotifyMode() && !event.repeat) {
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
