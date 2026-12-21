import { Component, ElementRef, OnDestroy, afterNextRender, inject, viewChild } from '@angular/core';
import { SyncService } from '../sync/sync.service';
import { AlphaTabService } from './alphatab.service';

/** Hosts the alphaTab rendering surface. Click a beat to seek Spotify there. */
@Component({
  selector: 'app-tab-view',
  template: `
    <div class="scroll" #scroll>
      <div class="paper">
        <div #host></div>
      </div>
      @if (!tab.fileName()) {
        <div class="empty">Pick a Guitar Pro file to get started.</div>
      }
    </div>
  `,
  styleUrl: './tab-view.scss',
})
export class TabViewComponent implements OnDestroy {
  protected readonly tab = inject(AlphaTabService);
  private readonly sync = inject(SyncService);
  private readonly host = viewChild.required<ElementRef<HTMLElement>>('host');
  private readonly scroll = viewChild.required<ElementRef<HTMLElement>>('scroll');

  constructor() {
    afterNextRender(() => {
      this.tab.init(this.host().nativeElement, this.scroll().nativeElement);
      this.sync.start();
    });
  }

  ngOnDestroy(): void {
    this.sync.stop();
    this.tab.destroyApi();
  }
}
