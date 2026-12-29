import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { AlphaTabService } from '../../../services/alphatab.service';
import { SyncService } from '../../../services/sync.service';
import { YouTubePlayerService } from '../../../services/youtube-player.service';
import { parseYouTubeId, youTubeSearchUrl, youTubeVideoKey } from '../../../utils/youtube';

/** Picks the YouTube video for the tab and shows the embedded player. */
@Component({
  selector: 'app-youtube-panel',
  templateUrl: './youtube-panel.component.html',
  styleUrls: ['../../../../styles/panel.scss', './youtube-panel.component.scss'],
  host: {
    '(window:blur)': 'onWindowBlur()',
  },
})
export class YouTubePanelComponent {
  protected readonly youTubePlayerService = inject(YouTubePlayerService);
  protected readonly alphaTabService = inject(AlphaTabService);
  protected readonly syncService = inject(SyncService);
  private readonly host = viewChild.required<ElementRef<HTMLElement>>('host');

  protected readonly link = signal('');
  protected readonly invalid = signal(false);
  protected readonly videoSaved = computed(
    () =>
      this.youTubePlayerService.videoId() !== null &&
      this.youTubePlayerService.videoId() === this.syncService.savedVideoId(),
  );
  protected readonly saving = signal(false);
  protected readonly searchUrl = computed(() =>
    youTubeSearchUrl(this.alphaTabService.songTitle(), this.alphaTabService.artist()),
  );

  public constructor() {
    afterNextRender(() => void this.youTubePlayerService.attach(this.host().nativeElement));
    inject(DestroyRef).onDestroy(() => this.youTubePlayerService.detach(this.host().nativeElement));
  }

  protected loadLink(): void {
    const id = parseYouTubeId(this.link());
    this.invalid.set(id === null);
    if (!id) {
      return;
    }
    const file = this.alphaTabService.fileName();
    if (file) {
      localStorage.setItem(youTubeVideoKey(file), id);
    }
    this.link.set('');
    // Leave the field, so Space plays/pauses instead of typing.
    (document.activeElement as HTMLElement | null)?.blur();
    void this.youTubePlayerService.load(id);
  }

  /**
   * Clicking the video focuses its iframe, which then gets all key presses (Space would bypass the
   * app). Take focus back, so the keyboard shortcuts keep working; clicks still reach the player.
   */
  protected onWindowBlur(): void {
    setTimeout(() => {
      const active = document.activeElement;
      if (active instanceof HTMLIFrameElement && this.host().nativeElement.contains(active)) {
        active.blur();
      }
    });
  }

  protected async saveVideo(): Promise<void> {
    this.saving.set(true);
    try {
      await this.syncService.saveTabVideo();
    } finally {
      this.saving.set(false);
    }
  }

  protected openSearch(): void {
    const url = this.searchUrl();
    if (url) {
      window.open(url, '_blank', 'noopener');
    }
  }
}
