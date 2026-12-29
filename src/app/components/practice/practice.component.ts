import { DecimalPipe } from '@angular/common';
import { Component, DestroyRef, computed, inject, signal, viewChild } from '@angular/core';
import { PlaybackMode } from '../../models/playback-mode.enum';
import { PlayerStatus } from '../../models/player-status.enum';
import { AlphaTabService } from '../../services/alphatab.service';
import { PlaybackService } from '../../services/playback.service';
import { SpotifyAuthService } from '../../services/spotify-auth.service';
import { MediaSourceService } from '../../services/media-source.service';
import { SpotifyPlayerService } from '../../services/spotify-player.service';
import { SyncService } from '../../services/sync.service';
import { formatMs } from '../../utils/format';
import { DrumKeyPanelComponent } from './drum-key-panel/drum-key-panel.component';
import { PracticePanelComponent } from './practice-panel/practice-panel.component';
import { SyncPanelComponent } from './sync-panel/sync-panel.component';
import { TabViewComponent } from './tab-view/tab-view.component';
import { TrackSearchComponent } from './track-search/track-search.component';
import { YouTubePanelComponent } from './youtube-panel/youtube-panel.component';

@Component({
  selector: 'app-practice',
  imports: [
    DecimalPipe,
    TabViewComponent,
    SyncPanelComponent,
    TrackSearchComponent,
    PracticePanelComponent,
    DrumKeyPanelComponent,
    YouTubePanelComponent,
  ],
  templateUrl: './practice.component.html',
  styleUrl: './practice.component.scss',
  host: {
    '(document:keydown)': 'onKeydown($event)',
    '(document:keyup)': 'onKeyup($event)',
  },
})
export default class PracticeComponent {
  protected readonly spotifyAuthService = inject(SpotifyAuthService);
  protected readonly spotifyPlayerService = inject(SpotifyPlayerService);
  protected readonly mediaSourceService = inject(MediaSourceService);
  protected readonly alphaTabService = inject(AlphaTabService);
  protected readonly syncService = inject(SyncService);
  protected readonly playbackService = inject(PlaybackService);
  private readonly syncPanel = viewChild(SyncPanelComponent);

  protected readonly PlayerStatus = PlayerStatus;
  protected readonly PlaybackMode = PlaybackMode;
  protected readonly showDrumKey = signal(false);
  protected readonly now = signal(performance.now());
  protected readonly position = computed(() => {
    this.now();
    return formatMs(this.playbackService.positionMs(), false);
  });
  protected readonly volumePercent = computed(() =>
    Math.round(this.mediaSourceService.player().volume() * 100),
  );
  protected readonly duration = computed(() => {
    this.now();
    this.mediaSourceService.player().durationMs();
    return formatMs(this.playbackService.durationMs(), false);
  });
  protected readonly showTransport = computed(
    () => !this.playbackService.externalMode() || this.mediaSourceService.player().ready(),
  );
  /** The recording that plays (and has an error), or null in synth mode. */
  protected readonly player = computed(() =>
    this.playbackService.externalMode() ? this.mediaSourceService.player() : null,
  );

  public constructor() {
    const timer = setInterval(() => this.now.set(performance.now()), 250);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected onFilePicked(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (file) {
      void this.alphaTabService.loadFile(file);
    }
    input.value = '';
  }

  protected onSamplePicked(event: Event): void {
    const select = event.target as HTMLSelectElement;
    const sample = this.alphaTabService.samples().find((s) => s.url === select.value);
    if (sample) {
      void this.alphaTabService.loadUrl(sample.url, sample.name);
    }
    select.value = '';
  }

  protected onTrackPicked(event: Event): void {
    this.alphaTabService.selectTrack(Number((event.target as HTMLSelectElement).value));
  }

  protected onVolume(value: string): void {
    this.playbackService.setVolume(Number(value) / 100);
  }

  /**
   * Keyboard shortcuts: Space play/pause, ←/→ seek 5 s, Home to start (or loop start), L loop the
   * current bar / end the loop, and with a recording B pin the nearest bar, T tap a downbeat,
   * Z undo the last tap.
   */
  protected onKeydown(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    const canPlay = this.playbackService.canPlay();
    if (isPlayPauseSpace(event)) {
      // Also stops the page from scrolling and a focused control from reacting (button click,
      // select opening, checkbox toggling).
      event.preventDefault();
      if (canPlay && !event.repeat) {
        this.playbackService.togglePlay();
      }
      return;
    }
    if (isEditable(event.target)) {
      return;
    }
    const hasTrack = this.player()?.track() != null;
    switch (event.code) {
      case 'ArrowLeft':
      case 'ArrowRight':
        if (canPlay && !isRange(event.target)) {
          event.preventDefault();
          this.playbackService.seekBy(event.code === 'ArrowLeft' ? -5_000 : 5_000);
        }
        break;
      case 'Home':
        if (canPlay) {
          event.preventDefault();
          this.playbackService.toStart();
        }
        break;
      case 'KeyL':
        if (!event.repeat && this.alphaTabService.timeline()) {
          if (this.playbackService.loop()) {
            this.playbackService.clearLoop();
          } else {
            this.playbackService.loopCurrentBar();
          }
        }
        break;
      case 'KeyB':
        if (hasTrack && !event.repeat) {
          this.syncService.addSyncPointAtCurrent();
        }
        break;
      case 'KeyT':
        if (hasTrack && !event.repeat) {
          const panel = this.syncPanel();
          if (panel) {
            panel.tapAt(event.timeStamp);
          } else {
            this.syncService.tap(event.timeStamp);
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
        if (this.playbackService.externalMode() && !event.repeat) {
          this.syncService.undoTap();
        }
        break;
    }
  }

  protected onKeyup(event: KeyboardEvent): void {
    // Buttons activate on Space keyup; the keydown handler already toggled playback.
    if (isPlayPauseSpace(event)) {
      event.preventDefault();
    }
  }

  protected logout(): void {
    this.spotifyPlayerService.disconnect();
    this.spotifyAuthService.logout();
  }
}

/** Space plays/pauses everywhere except in fields where it types a space. */
function isPlayPauseSpace(event: KeyboardEvent): boolean {
  return (
    event.code === 'Space' &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !typesSpace(event.target)
  );
}

function typesSpace(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  return (
    target.isContentEditable ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLInputElement &&
      ['text', 'search', 'email', 'url', 'password', 'tel'].includes(target.type))
  );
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
