import { parseYouTubeId, youTubeErrorMessage, youTubeSearchUrl, youTubeVideoKey } from './youtube';

describe('youtube utils', () => {
  describe('parseYouTubeId', () => {
    const id = 'onRk0sjSgFU';

    it.each([
      id,
      ` ${id} `,
      `https://www.youtube.com/watch?v=${id}`,
      `https://www.youtube.com/watch?list=PL123&v=${id}&t=42s`,
      `youtube.com/watch?v=${id}`,
      `https://m.youtube.com/watch?v=${id}`,
      `https://music.youtube.com/watch?v=${id}&feature=share`,
      `https://youtu.be/${id}`,
      `https://youtu.be/${id}?si=abc&t=10`,
      `https://www.youtube.com/shorts/${id}`,
      `https://www.youtube.com/embed/${id}?start=3`,
      `https://www.youtube-nocookie.com/embed/${id}`,
      `https://www.youtube.com/live/${id}`,
    ])('reads %s', (input) => {
      expect(parseYouTubeId(input)).toBe(id);
    });

    it.each([
      '',
      'karma police',
      'https://vimeo.com/123456789',
      'https://www.youtube.com/watch?v=short',
      'https://www.youtube.com/results?search_query=creep',
      `https://example.com/watch?v=${id}`,
    ])('rejects %s', (input) => {
      expect(parseYouTubeId(input)).toBeNull();
    });
  });

  describe('youTubeSearchUrl', () => {
    it('searches for title and artist', () => {
      expect(youTubeSearchUrl('Karma Police', 'Radiohead')).toBe(
        'https://www.youtube.com/results?search_query=Karma%20Police%20Radiohead',
      );
    });

    it('works without an artist and needs a title', () => {
      expect(youTubeSearchUrl('Creep', null)).toBe(
        'https://www.youtube.com/results?search_query=Creep',
      );
      expect(youTubeSearchUrl(null, 'Radiohead')).toBeNull();
      expect(youTubeSearchUrl('  ', 'Radiohead')).toBeNull();
    });
  });

  it('builds the per-tab video key', () => {
    expect(youTubeVideoKey('creep.gp')).toBe('pocket.youtube.video.creep.gp');
  });

  it('explains embedding errors', () => {
    expect(youTubeErrorMessage(150)).toContain("doesn't allow");
    expect(youTubeErrorMessage(101)).toBe(youTubeErrorMessage(150));
    expect(youTubeErrorMessage(100)).toContain('not found');
    expect(youTubeErrorMessage(7)).toContain('7');
  });
});
