import {
  Component,
  DestroyRef,
  ElementRef,
  OnDestroy,
  afterNextRender,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { AlphaTabService } from '../../../services/alphatab.service';
import { SyncService } from '../../../services/sync.service';

/** Size-based rendering scale, so a bar still fits on narrow screens. */
function scaleForWidth(width: number): number {
  if (width >= 900) {
    return 1;
  }
  return width >= 600 ? 0.85 : 0.7;
}

/** Hosts the alphaTab rendering surface. Click a beat to seek Spotify there. */
@Component({
  selector: 'app-tab-view',
  templateUrl: './tab-view.component.html',
  styleUrl: './tab-view.component.scss',
})
export class TabViewComponent implements OnDestroy {
  protected readonly alphaTabService = inject(AlphaTabService);
  private readonly syncService = inject(SyncService);
  private readonly host = viewChild.required<ElementRef<HTMLElement>>('host');
  private readonly scroll = viewChild.required<ElementRef<HTMLElement>>('scroll');
  private readonly autoScale = signal(1);

  public constructor() {
    const element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const observer = new ResizeObserver(([entry]) =>
      this.autoScale.set(scaleForWidth(entry.contentRect.width)),
    );
    observer.observe(element);
    inject(DestroyRef).onDestroy(() => observer.disconnect());
    this.autoScale.set(scaleForWidth(element.clientWidth || window.innerWidth));

    effect(() => this.alphaTabService.setScale(this.autoScale() * this.alphaTabService.zoom()));

    afterNextRender(() => {
      this.alphaTabService.init(this.host().nativeElement, this.scroll().nativeElement);
      this.syncService.start();
    });
  }

  public ngOnDestroy(): void {
    this.syncService.stop();
    this.alphaTabService.destroyApi();
  }
}
