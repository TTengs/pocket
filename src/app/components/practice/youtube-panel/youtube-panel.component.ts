import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { AlphaTabService } from '../../../services/alphatab.service';
import { YouTubePlayerService } from '../../../services/youtube-player.service';
import { parseYouTubeId, youTubeSearchUrl, youTubeVideoKey } from '../../../utils/youtube';

/** Picks the YouTube video for the tab and shows the embedded player. */
@Component({
  selector: 'app-youtube-panel',
  templateUrl: './youtube-panel.component.html',
  styleUrls: ['../../../../styles/panel.scss', './youtube-panel.component.scss'],
})
export class YouTubePanelComponent {
  protected readonly youTubePlayerService = inject(YouTubePlayerService);
  protected readonly alphaTabService = inject(AlphaTabService);
  private readonly host = viewChild.required<ElementRef<HTMLElement>>('host');

  protected readonly link = signal('');
  protected readonly invalid = signal(false);
  protected readonly searchUrl = computed(() =>
    youTubeSearchUrl(this.alphaTabService.songTitle(), this.alphaTabService.artist()),
  );

  public constructor() {
    afterNextRender(() => void this.youTubePlayerService.attach(this.host().nativeElement));
    inject(DestroyRef).onDestroy(() => this.youTubePlayerService.detach(this.host().nativeElement));

    // Each tab remembers its video.
    effect(() => {
      const file = this.alphaTabService.fileName();
      const stored = file ? localStorage.getItem(youTubeVideoKey(file)) : null;
      untracked(() => {
        if (stored && stored !== this.youTubePlayerService.videoId()) {
          void this.youTubePlayerService.load(stored);
        }
      });
    });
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
    void this.youTubePlayerService.load(id);
  }

  protected openSearch(): void {
    const url = this.searchUrl();
    if (url) {
      window.open(url, '_blank', 'noopener');
    }
  }
}
