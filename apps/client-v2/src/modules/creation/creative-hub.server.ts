import 'server-only';

import { readAvailableContent } from '../../lib/content/server';
import { formatMicroCreditsPlain } from '../../lib/credits';
import { canTryModel, showcaseExample, type CoreModelPricing } from '../models';
import {
  getPublicModelPricing,
  getPublishedModel,
  getPublishedModels,
  type PublishedModel,
  type PublishedModelCard,
} from '../models/server';
import type { ModelExample } from '../model-content';
import { hubKinds, type CreativeHubData, type HubKind, type HubWork } from './creative-hub-data';

export async function readCreativeHub(locale: string): Promise<CreativeHubData> {
  const groups = await Promise.all(
    hubKinds.map(async (output) => {
      const page = await readAvailableContent(
        getPublishedModels(locale, { output, sort: 'order', limit: 12 }),
      );
      return page?.docs.filter((card) => card.modelKind === output).slice(0, 4);
    }),
  );
  const cards = groups.flatMap((group) => group ?? []);
  const [models, pricing] = await Promise.all([
    readDetails(locale, cards),
    getPublicModelPricing(
      cards.map((card) => card.modelId),
      { locale },
    ),
  ]);
  const prices = new Map(
    pricing.status === 'available' ? pricing.models.map((item) => [item.modelId, item]) : [],
  );
  const collections = models.flatMap((model) =>
    model ? [modelWorks(model, prices.get(model.modelId))] : [],
  );
  const works: HubWork[] = [];
  const count = Math.max(0, ...collections.map((items) => items.length));
  for (let index = 0; index < count; index++) {
    for (const collection of collections) {
      if (collection[index]) works.push(collection[index]);
      if (works.length === 120) return { works, unavailable: false };
    }
  }
  return {
    works,
    unavailable:
      works.length === 0 && (groups.some((group) => !group) || models.some((model) => !model)),
  };
}

async function readDetails(locale: string, cards: PublishedModelCard[]) {
  const results: (PublishedModel | null)[] = [];
  for (let index = 0; index < cards.length; index += 4) {
    const batch = cards.slice(index, index + 4).map(async (card) => {
      const model = await readAvailableContent(getPublishedModel(locale, card.slug));
      if (
        model?.id !== card.id ||
        model.modelId !== card.modelId ||
        model.revision !== card.revision ||
        model.modelKind !== card.modelKind
      )
        return null;
      return model;
    });
    results.push(...(await Promise.all(batch)));
  }
  return results;
}

function modelWorks(model: PublishedModel, pricing?: CoreModelPricing): HubWork[] {
  const kind = model.modelKind;
  if (kind !== 'image' && kind !== 'video' && kind !== 'audio') return [];
  const topics = model.tags
    .filter((tag) => !['hot', 'new'].includes(tag.key))
    .map(({ key, name }) => ({ key, name }));
  const badge = model.tags.find((tag) => ['new', 'hot'].includes(tag.key))?.name;
  const ready = canTryModel({
    modelId: model.modelId,
    modelKind: kind,
    price: pricing,
    priceUnavailable: !pricing,
  });
  return model.showcase.flatMap((item) => {
    if (item.mediaType !== kind || !item.media) return [];
    const media = item.assets[item.media];
    if (!media?.url) return [];
    const poster = item.poster ? item.assets[item.poster] : undefined;
    const dimensions = kind === 'image' ? media : poster;
    const { prompt, settings } = showcaseExample(item);
    const resolution = selectedResolution(settings.resolution);
    return [
      {
        id: item.id,
        kind,
        slug: model.slug,
        model: model.name,
        title: item.title,
        description: item.description,
        prompt,
        resolution,
        topics,
        badge,
        url: media.url,
        poster: poster?.url,
        width: dimensions?.width ?? undefined,
        height: dimensions?.height ?? undefined,
        alt: item.alt || item.title,
        remix: item.usage === 'remix' && item.recipe !== null && ready,
        source: item.provenance,
        price: workPrice(pricing, kind, settings),
      },
    ];
  });
}

function selectedResolution(value: unknown) {
  return typeof value === 'string' ? value : undefined;
}
function workPrice(
  pricing: CoreModelPricing | undefined,
  kind: HubKind,
  settings: ModelExample['settings'],
): HubWork['price'] {
  if (!pricing?.available || pricing.pricingStatus !== 'available') return undefined;
  const directory = pricing.directoryPrice;
  if (directory?.kind === 'details') return minimumPrice(directory, kind);
  if (directory?.kind !== 'single' || kind === 'audio') return undefined;
  const unit = kind === 'image' ? 'image' : 'second';
  const rows = pricing.rows.filter(
    (row) =>
      row.unit === unit &&
      (row.resolution === null || row.resolution === settings.resolution) &&
      (row.generateAudio === null || row.generateAudio === settings.generateAudio) &&
      (row.durations.length === 0 ||
        (typeof settings.durationSeconds === 'number' &&
          row.durations.includes(settings.durationSeconds))),
  );
  const [rate] = rows;
  if (!rate || rows.some((row) => row.priceMicro !== rate.priceMicro)) return undefined;
  return {
    unit,
    credits: formatMicroCreditsPlain(rate.priceMicro),
    discount: rows.every((row) => row.discount === rate.discount) ? rate.discount : null,
    minimum: false,
  };
}

function minimumPrice(
  directory: Extract<CoreModelPricing['directoryPrice'], { kind: 'details' }>,
  kind: HubKind,
): HubWork['price'] {
  const fee = directory.minimum;
  if (!fee || fee.unitLabel || fee.unitQuantity !== '1') return undefined;
  if ((kind === 'image' && fee.unit !== 'count') || (kind !== 'image' && fee.unit !== 'second'))
    return undefined;
  return {
    unit: kind === 'image' ? 'image' : 'second',
    credits: fee.priceCredits,
    discount: directory.discount,
    minimum: true,
  };
}
