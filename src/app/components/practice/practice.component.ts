import { Component, computed, effect, inject, signal, viewChild } from '@angular/core';
import { PlaybackMode } from '../../models/playback-mode.enum';
import { PlayerStatus } from '../../models/player-status.enum';
import { AlphaTabService, MAX_ZOOM, MIN_ZOOM } from '../../services/alphatab.service';
import { LibraryService } from '../../services/library.service';
import { PlaybackService } from '../../services/playback.service';
import { SpotifyAuthService } from '../../services/spotify-auth.service';
import { MediaSourceService } from '../../services/media-source.service';
import { SpotifyPlayerService } from '../../services/spotify-player.service';
import { SyncService } from '../../services/sync.service';
import { TAB_EXTENSIONS } from '../../utils/library';
import { DrumKeyPanelComponent } from './drum-key-panel/drum-key-panel.component';
import { SaveTabDialogComponent } from './save-tab-dialog/save-tab-dialog.component';
import { PracticePanelComponent } from './practice-panel/practice-panel.component';
import { SyncPanelComponent } from './sync-panel/sync-panel.component';
import { TabViewComponent } from './tab-view/tab-view.component';
import { TrackSearchComponent } from './track-search/track-search.component';
import { TransportComponent } from './transport/transport.component';
import { YouTubePanelComponent } from './youtube-panel/youtube-panel.component';

export type PanelPane = 'practice' | 'youtube' | 'sync';

const PANE_KEY = 'pocket.panelTab';
const COLLAPSED_KEY = 'pocket.panelCollapsed';
/** Must match the `phone` breakpoint in styles/breakpoints.scss. */
const PHONE_QUERY = '(max-width: 767px), (max-height: 500px)';

function loadPane(): PanelPane {
  const pane = localStorage.getItem(PANE_KEY);
  return pane === 'youtube' || pane === 'sync' ? pane : 'practice';
}

@Component({
  selector: 'app-practice',
  imports: [
    TabViewComponent,
    SyncPanelComponent,
    TrackSearchComponent,
    PracticePanelComponent,
    DrumKeyPanelComponent,
    YouTubePanelComponent,
    TransportComponent,
    SaveTabDialogComponent,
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
  protected readonly libraryService = inject(LibraryService);
  protected readonly syncPanel = viewChild(SyncPanelComponent);

  protected readonly PlayerStatus = PlayerStatus;
  protected readonly PlaybackMode = PlaybackMode;
  protected readonly minZoom = MIN_ZOOM;
  protected readonly maxZoom = MAX_ZOOM;
  protected readonly tabAccept = TAB_EXTENSIONS.join(',');
  protected readonly libraryAccept = [...TAB_EXTENSIONS, '.json'].join(',');
  protected readonly showDrumKey = signal(false);
  /** The chosen side panel tab; the YouTube tab only exists in YouTube mode. */
  protected readonly pane = signal<PanelPane>(loadPane());
  protected readonly activePane = computed<PanelPane>(() =>
    this.pane() === 'youtube' && this.playbackService.mode() !== PlaybackMode.YouTube
      ? 'practice'
      : this.pane(),
  );
  /** Tablet and desktop: the side panel is hidden. */
  protected readonly panelCollapsed = signal(localStorage.getItem(COLLAPSED_KEY) === 'true');
  /** Phones: the side panel's bottom sheet is shown. */
  protected readonly sheetOpen = signal(false);
  /** The recording that plays (and has an error), or null in synth mode. */
  protected readonly player = computed(() =>
    this.playbackService.externalMode() ? this.mediaSourceService.player() : null,
  );
  protected readonly volumePercent = computed(() =>
    Math.round(this.mediaSourceService.player().volume() * 100),
  );
  protected readonly canTap = computed(
    () =>
      this.player()?.track() != null &&
      this.alphaTabService.timeline() != null &&
      this.mediaSourceService.player().playing(),
  );
  protected readonly canPin = computed(
    () => this.player()?.track() != null && this.alphaTabService.timeline() != null,
  );

  public constructor() {
    effect(() => localStorage.setItem(PANE_KEY, this.pane()));
    effect(() => localStorage.setItem(COLLAPSED_KEY, String(this.panelCollapsed())));
  }

  /** Shows a panel tab, opening the panel (or the phone sheet) if needed. */
  protected openPane(pane: PanelPane): void {
    this.pane.set(pane);
    this.panelCollapsed.set(false);
    if (matchMedia(PHONE_QUERY).matches) {
      this.sheetOpen.set(true);
    }
  }

  /** Places a header menu below its button (phones show it as a bottom sheet via CSS). */
  protected placeMenu(event: Event, anchor: HTMLElement): void {
    if ((event as ToggleEvent).newState === 'closed') {
      return;
    }
    const menu = event.target as HTMLElement;
    const rect = anchor.getBoundingClientRect();
    menu.style.top = `${rect.bottom + 4}px`;
    menu.style.right = `${Math.max(4, window.innerWidth - rect.right)}px`;
  }

  protected onFilePicked(event: Event, menu: HTMLElement): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (file) {
      void this.alphaTabService.loadFile(file);
      menu.hidePopover();
    }
    input.value = '';
  }

  protected onSamplePicked(event: Event, menu: HTMLElement): void {
    const select = event.target as HTMLSelectElement;
    const sample = this.alphaTabService.samples().find((s) => s.url === select.value);
    if (sample) {
      void this.alphaTabService.loadUrl(sample.url, sample.name);
      menu.hidePopover();
    }
    select.value = '';
  }

  protected onLibraryPicked(event: Event, menu: HTMLElement): void {
    const select = event.target as HTMLSelectElement;
    if (select.value) {
      void this.libraryService.open(select.value);
      menu.hidePopover();
    }
    select.value = '';
  }

  protected onLibraryUpload(event: Event, menu: HTMLElement): void {
    const input = event.target as HTMLInputElement;
    const files = [...(input.files ?? [])];
    if (files.length) {
      void this.libraryService.upload(files);
      menu.hidePopover();
    }
    input.value = '';
  }

  protected async onUnlock(event: Event, password: HTMLInputElement): Promise<void> {
    event.preventDefault();
    if (await this.libraryService.unlock(password.value)) {
      password.value = '';
    }
  }

  protected onTrackPicked(event: Event): void {
    this.alphaTabService.selectTrack(Number((event.target as HTMLSelectElement).value));
  }

  protected onVolume(value: string): void {
    this.playbackService.setVolume(Number(value) / 100);
  }

  /** Taps react on pointer down: a click only fires on release, which is too late. */
  protected onTapPointer(event: PointerEvent): void {
    if (event.button === 0) {
      event.preventDefault();
      this.tap(event.timeStamp);
    }
  }

  /** Keyboard activation of the focused button (Enter); pointer clicks are handled on pointerdown. */
  protected onTapClick(event: MouseEvent): void {
    if (event.detail === 0) {
      this.tap(event.timeStamp);
    }
  }

  private tap(timeStamp: number): void {
    const panel = this.syncPanel();
    if (panel) {
      panel.tapAt(timeStamp);
    } else {
      this.syncService.tap(timeStamp);
    }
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
          this.tap(event.timeStamp);
        }
        break;
      case 'KeyK':
        if (!event.repeat) {
          this.showDrumKey.update((v) => !v);
        }
        break;
      case 'Escape':
        this.showDrumKey.set(false);
        this.sheetOpen.set(false);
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
