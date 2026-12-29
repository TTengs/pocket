import {
  Component,
  ElementRef,
  OnDestroy,
  afterNextRender,
  inject,
  viewChild,
} from '@angular/core';
import { AlphaTabService } from '../../../services/alphatab.service';
import { SyncService } from '../../../services/sync.service';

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

  public constructor() {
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
