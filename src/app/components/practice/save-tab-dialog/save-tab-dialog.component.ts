import { Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { AlphaTabService } from '../../../services/alphatab.service';
import { LibraryService } from '../../../services/library.service';
import { SyncService } from '../../../services/sync.service';
import { isValidLibraryName, libraryTabName, parseArtistSong } from '../../../utils/library';

/** Saves the loaded tab to the library as `Artist - Song`, with its timing. */
@Component({
  selector: 'app-save-tab-dialog',
  templateUrl: './save-tab-dialog.component.html',
  styleUrl: './save-tab-dialog.component.scss',
})
export class SaveTabDialogComponent {
  protected readonly libraryService = inject(LibraryService);
  private readonly alphaTabService = inject(AlphaTabService);
  private readonly syncService = inject(SyncService);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  protected readonly artist = signal('');
  protected readonly song = signal('');
  protected readonly name = computed(() =>
    libraryTabName({ artist: this.artist(), song: this.song() }),
  );
  protected readonly valid = computed(
    () => !!this.artist().trim() && !!this.song().trim() && isValidLibraryName(this.name()),
  );
  protected readonly exists = computed(() =>
    this.libraryService.tabs().some((t) => t.name === this.name()),
  );

  /** Opens the dialog, filled in from the file name (`Artist - Song.gp`) or else the tab itself. */
  public open(): void {
    this.libraryService.error.set(null);
    const parsed = parseArtistSong(this.alphaTabService.fileName() ?? '');
    this.artist.set(parsed?.artist ?? this.alphaTabService.artist() ?? '');
    this.song.set(parsed?.song ?? this.alphaTabService.songTitle() ?? '');
    this.dialog().nativeElement.showModal();
  }

  protected close(): void {
    this.dialog().nativeElement.close();
  }

  protected async save(event: Event): Promise<void> {
    event.preventDefault();
    if (!this.valid() || this.libraryService.busy()) {
      return;
    }
    const timing = await this.syncService.currentTimingFile();
    if (await this.libraryService.saveTab(this.name(), timing)) {
      this.close();
    }
  }

  protected onInput(target: 'artist' | 'song', event: Event): void {
    this[target].set((event.target as HTMLInputElement).value);
  }
}
