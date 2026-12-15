import { expect, it } from 'vitest';
import { publishedModelViewFixture } from '../../testing';
import { catalogPreviews } from '../catalog-previews';
it('projects poster and video by exact document id without borrowing media for a sibling', () => {
  const card = publishedModelViewFixture();
  const image = { url: '/poster.webp', width: 400, height: 250, alt: 'Preview' };
  const playback = { ...image, url: '/film.mp4' };
  const result = catalogPreviews([
    { ...card, preview: { image, playback, alt: 'Output', source: 'selection' } },
    { ...card, id: 'sibling', preview: null },
    { ...card, id: 'still', preview: { image, playback: null, alt: 'Photo', source: 'selection' } },
  ]);
  expect(result).toEqual({
    [card.id]: { mediaType: 'video', url: playback.url, posterUrl: image.url, alt: 'Output' },
    sibling: null,
    still: { mediaType: 'image', url: image.url, alt: 'Photo' },
  });
});
