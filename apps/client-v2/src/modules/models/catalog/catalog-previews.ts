import type { PublishedModelCard } from '../published-model-contract';
import type { CatalogModelPreviews } from './catalog-model-preview';
export function catalogPreviews(cards: readonly PublishedModelCard[]): CatalogModelPreviews {
  return Object.fromEntries(
    cards.map(({ id, preview }) => [
      id,
      preview
        ? {
            mediaType: preview.playback ? 'video' : 'image',
            url: preview.playback?.url ?? preview.image.url,
            alt: preview.alt,
            ...(preview.playback ? { posterUrl: preview.image.url } : {}),
          }
        : null,
    ]),
  );
}
