import 'server-only';
import { cache } from 'react';
import { readPublicEnvelope } from '../../../../lib/content/server';
import type { PublishedModelsQuery } from '../../published-model-contract';
import { parseModelCard } from './parse-model-card.server';
import { parsePublishedModel } from './parse-published-model.server';
import { normalizePublishedModelsQuery } from './published-model-query.server';
import { parseModelFacets } from './parse-model-facets.server';
import {
  invalidModel,
  integer,
  text,
  choices,
  list,
  record,
  localeCode,
  modelSlug,
} from './model-values.server';

export const getPublishedModelPage = cache(
  async (locale: string, slug: string, signal?: AbortSignal) => {
    localeCode(locale);
    modelSlug(slug);
    const { data } = await readPublicEnvelope(`/v1/public/models/${slug}`, { locale }, signal);
    const model = parsePublishedModel(data.model, { locale, slug });
    return { model, ...parseModelRelations(data, model.id) };
  },
);

export const getPublishedModel = cache(
  async (locale: string, slug: string, signal?: AbortSignal) =>
    (await getPublishedModelPage(locale, slug, signal)).model,
);

export async function getPublishedModels(
  locale: string,
  query?: PublishedModelsQuery,
  {
    signal,
    categoryFacetScope,
  }: { signal?: AbortSignal; categoryFacetScope?: 'without-category' } = {},
) {
  localeCode(locale);
  const normalized = normalizePublishedModelsQuery(query);
  const needsUnfilteredCategories =
    categoryFacetScope === 'without-category' && normalized.values.category !== undefined;
  const [{ data }, categories] = await Promise.all([
    readPublicEnvelope('/v1/public/models', { locale, ...normalized.values }, signal),
    needsUnfilteredCategories ? readCategoryFacets(locale, normalized.values, signal) : null,
  ]);
  const pagination = record(data.pagination);
  const page = integer(pagination.page);
  const limit = integer(pagination.pageSize);
  const totalDocs = integer(pagination.total, 0);
  const totalPages = integer(pagination.totalPages, 0);
  const docs = uniqueModels(list(data.models, (entry) => parseModelCard(entry), 100));
  if (
    page !== normalized.page ||
    limit !== normalized.limit ||
    totalPages !== Math.ceil(totalDocs / limit) ||
    docs.length !== Math.max(0, Math.min(limit, totalDocs - (page - 1) * limit))
  )
    invalidModel();
  const facets = parseModelFacets(data.facets, locale);
  if (categories !== null) facets.categories = categories;
  return {
    docs,
    page,
    limit,
    totalDocs,
    totalPages,
    hasNextPage: page < totalPages,
    hasPrevPage: page > 1,
    facets,
  };
}

async function readCategoryFacets(
  locale: string,
  values: Record<string, string | number | boolean>,
  signal?: AbortSignal,
) {
  const query: Record<string, string | number | boolean> = {
    locale,
    ...values,
    page: 1,
    pageSize: 1,
  };
  delete query.category;
  const { data } = await readPublicEnvelope('/v1/public/models', query, signal);
  return parseModelFacets(data.facets, locale).categories;
}

function uniqueModels<T extends { id: string; slug: string }>(models: T[]) {
  if (
    new Set(models.map((model) => model.slug)).size !== models.length ||
    new Set(models.map((model) => model.id)).size !== models.length
  )
    invalidModel();
  return models;
}

export function parseModelRelations(
  data: Record<string, unknown>,
  modelId: string,
  preview = false,
) {
  const related = uniqueModels(
    list(
      data.related,
      (entry) => {
        const { reason, ...card } = record(entry);
        return { ...parseModelCard(card, preview), reason: text(reason, 512) };
      },
      3,
    ),
  );
  const variants = uniqueModels(list(data.variants, (entry) => parseModelCard(entry, preview), 3));
  const comparisons = uniqueModels(
    list(data.comparisons, (entry) => parseModelCard(entry, preview)),
  );
  const comparisonDimensions = choices(data.comparisonDimensions, [
    'contextWindowTokens',
    'maxOutputTokens',
    'maxResolution',
    'maxDurationSeconds',
    'dimensions',
    'sampleRateHz',
    'inputs',
    'outputs',
    'tasks',
    'price',
  ]);
  if ([...related, ...variants, ...comparisons].some((item) => item.id === modelId)) invalidModel();
  return { related, variants, comparisons, comparisonDimensions };
}
