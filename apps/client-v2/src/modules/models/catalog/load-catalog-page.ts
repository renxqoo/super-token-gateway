import { fetchPageApi } from '../../../lib/page-language';
import {
  pricingRowSchema,
  pricingSummarySchema,
  directoryPriceSchema,
  officialTokenPriceSchema,
} from '../model-pricing-schema';
import { z } from 'zod';
import type { PublishedModelCard, PublishedModelsQuery } from '../published-model-contract';
import { modelCategoryKeyPattern, PUBLISHED_MODEL_KINDS } from '../published-model-contract';
import type { CatalogPage } from './catalog-page';
import { publishedCatalogHref } from '../published/published-catalog-navigation';

const previewUrl = z
  .string()
  .refine((value) => /^https?:\/\//.test(value) || value.startsWith('/api/content-preview/media/'));

const asset = z
  .object({
    url: z
      .string()
      .refine(
        (value) =>
          value.startsWith('https://') ||
          value.startsWith('http://') ||
          value.startsWith('/api/content-preview/media/'),
      ),
    alt: z.string(),
    width: z.number().int().positive().nullable(),
    height: z.number().int().positive().nullable(),
  })
  .nullable();
const model: z.ZodType<PublishedModelCard> = z.strictObject({
  id: z.uuid(),
  modelId: z.string(),
  slug: z.string(),
  name: z.string(),
  developer: z.string(),
  tags: z.array(
    z.object({
      id: z.uuid(),
      key: z.string(),
      name: z.string(),
      description: z.string().nullable(),
    }),
  ),
  summary: z.string(),
  category: z.strictObject({
    id: z.uuid(),
    key: z.string().max(120).regex(modelCategoryKeyPattern),
    name: z.string().min(1).max(128),
  }),
  modelKind: z.enum(PUBLISHED_MODEL_KINDS),
  developerId: z.uuid().nullable(),
  preview: z
    .strictObject({ image: asset.unwrap(), playback: asset, alt: z.string(), source: z.string() })
    .nullable(),
  tasks: z.array(z.string()),
  inputModalities: z.array(z.string()),
  outputModalities: z.array(z.string()),
  capabilities: z.array(z.string()),
  specifications: z.strictObject({
    imageMaxResolution: z.string().optional(),
    maxImagesPerRequest: z.number().nullable(),
    videoMaxResolution: z.string().nullable(),
    videoMaxDurationSeconds: z.number().nullable(),
    dimensions: z.number().nullable(),
    maxInputTokens: z.number().nullable(),
    sampleRateHz: z.number().nullable(),
    audioMaxDurationSeconds: z.number().nullable(),
    languages: z.array(z.string()),
    contextWindowTokens: z.number().nullable(),
    maxOutputTokens: z.number().nullable(),
    parameterCountBillions: z.number().nullable(),
    licenseName: z.string().nullable(),
    licenseUrl: z.string().nullable(),
  }),
  logo: asset,
  cover: asset,
  developerLogo: asset,

  contentUpdatedAt: z.string(),
  revision: z.string(),
});
const pricing = z.discriminatedUnion('status', [
  z.object({ status: z.literal('unavailable') }),
  z.object({
    status: z.literal('available'),
    incomplete: z.boolean().optional(),
    unavailableModelIds: z.array(z.string()).max(100).optional(),
    models: z
      .array(
        z.object({
          modelId: z.string(),
          modelName: z.string(),
          displayName: z.string().optional(),
          available: z.boolean(),
          trialKinds: z.array(z.enum(PUBLISHED_MODEL_KINDS)).optional(),
          supportsChat: z.boolean().optional(),
          priceVersion: z.number().int().positive().optional(),
          pricingStatus: z.enum(['available', 'unavailable']),
          summaries: z.array(pricingSummarySchema).max(100),
          directoryPrice: directoryPriceSchema,
          officialTokenPrice: officialTokenPriceSchema.optional(),
          rows: z.array(pricingRowSchema).max(100),
        }),
      )
      .max(100),
  }),
]);
const publication: z.ZodType<CatalogPage> = z.object({
  pricing,
  previews: z.record(
    z.string(),
    z
      .object({
        mediaType: z.enum(['image', 'video', 'audio']),
        url: previewUrl,
        alt: z.string(),
        posterUrl: previewUrl.optional(),
        sourceLabel: z.string().optional(),
        sourceUrl: z.url({ protocol: /^https?$/ }).optional(),
      })
      .nullable(),
  ),
  docs: z.array(model).max(100),
  page: z.number().int().positive(),
  limit: z.number().int().min(1).max(100),
  totalDocs: z.number().int().nonnegative(),
  totalPages: z.number().int().nonnegative(),
  hasNextPage: z.boolean(),
  hasPrevPage: z.boolean(),
});

export async function loadCatalogPage(
  locale: string,
  query: PublishedModelsQuery,
  signal: AbortSignal,
) {
  const params = new URLSearchParams(publishedCatalogHref(query).split('?')[1]);
  params.set('locale', locale);
  const response = await fetchPageApi(
    `/api/content-models?${params}`,
    { signal, cache: 'no-store' },
    locale,
  );
  if (!response.ok) throw new Error('Catalog page unavailable');
  const data: unknown = await response.json();
  const page = publication.parse(data);
  if (
    page.page !== query.page ||
    page.limit !== (query.limit ?? 20) ||
    page.hasNextPage !== page.page < page.totalPages ||
    page.totalPages !== Math.ceil(page.totalDocs / page.limit) ||
    page.docs.length !==
      Math.max(0, Math.min(page.limit, page.totalDocs - (page.page - 1) * page.limit))
  )
    throw new Error('Invalid catalog pagination');
  return page;
}
