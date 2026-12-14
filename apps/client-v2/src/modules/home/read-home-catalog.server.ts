import 'server-only';
import { getPublicModelPricing, type PublishedModelCard } from '../models/server';
import { getModelContentHref } from '../model-content';
import type { HomeCatalogSection } from './home-catalog-contract';
export async function readHomeCatalog(
  locale: string,
  cards: readonly PublishedModelCard[],
): Promise<HomeCatalogSection> {
  if (cards.length === 0) return { state: 'empty', models: [] };
  const pricing = await getPublicModelPricing([...new Set(cards.map((card) => card.modelId))], {
    locale,
  });
  return homeCatalogCards(locale, cards, pricing);
}
export function homeCatalogCards(
  locale: string,
  cards: readonly PublishedModelCard[],
  pricing?: Awaited<ReturnType<typeof getPublicModelPricing>>,
): HomeCatalogSection {
  const byId = new Map(
    pricing?.status === 'available' ? pricing.models.map((model) => [model.modelId, model]) : [],
  );
  return {
    state: 'ready',
    models: cards.map((card) => ({
      id: card.id,
      developerId: card.developerId,
      modelId: card.modelId,
      modelKind: card.modelKind,
      slug: card.slug,
      name: card.name,
      developer: card.developer,
      developerLogo: card.developerLogo,
      summary: card.summary,
      medium: card.modelKind,
      href: getModelContentHref(card.slug, locale),
      tasks: card.tasks,
      preview: card.preview ? { ...card.preview.image, alt: card.preview.alt } : null,
      priceUnavailable:
        pricing?.status === 'unavailable' || !!pricing?.unavailableModelIds?.includes(card.modelId),
      price: byId.get(card.modelId) ?? null,
    })),
  };
}
