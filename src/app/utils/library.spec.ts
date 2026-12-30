import { isValidLibraryName, libraryUpload } from './library';

describe('libraryUpload', () => {
  it('maps Guitar Pro files to tab names', () => {
    expect(libraryUpload('Radiohead - Creep.gp')).toEqual({
      name: 'Radiohead - Creep',
      kind: 'tab',
    });
    expect(libraryUpload('Song.GP5')).toEqual({ name: 'Song', kind: 'tab' });
    expect(libraryUpload('Song.gpx')).toEqual({ name: 'Song', kind: 'tab' });
  });

  it('maps timing files to their tab', () => {
    expect(libraryUpload('Radiohead - Karma Police.json')).toEqual({
      name: 'Radiohead - Karma Police',
      kind: 'timing',
    });
    expect(libraryUpload('Song.gp.json')).toEqual({ name: 'Song', kind: 'timing' });
  });

  it('ignores other files', () => {
    expect(libraryUpload('notes.txt')).toBeNull();
    expect(libraryUpload('.gp')).toBeNull();
    expect(libraryUpload('.hidden.gp')).toBeNull();
  });
});

describe('isValidLibraryName', () => {
  it('rejects names that are unsafe as file names', () => {
    expect(isValidLibraryName('Artist - Song')).toBe(true);
    for (const name of ['', ' x', 'x ', '.x', 'a/b', 'a\\b', 'a:b', 'a\nb', 'x'.repeat(201)]) {
      expect(isValidLibraryName(name)).toBe(false);
    }
  });
});
