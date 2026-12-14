import 'server-only';
import { isContentId } from '../../../../lib/content/content-id';
import { hasControlCharacters } from '../../../../lib/validation';
import { ContentReadError } from '../../../../lib/content/server';
import {
  PUBLISHED_MODEL_CAPABILITIES,
  PUBLISHED_MODEL_MODALITIES,
  PUBLISHED_MODEL_TASKS,
  modelCategoryKeyPattern,
  type PublishedModelsQuery,
} from '../../published-model-contract';

const allowed = new Set([
  'budget',
  'search',
  'category',
  'availableOnly',
  'developer',
  'ids',
  'page',
  'limit',
  'sort',
  'task',
  'input',
  'output',
  'capability',
]);

export function normalizePublishedModelsQuery(query: PublishedModelsQuery = {}) {
  checkFilters(query);
  const page = positive(query.page ?? 1);
  const limit = positive(query.limit ?? 20);
  if (limit > 100 || !Number.isSafeInteger((page - 1) * limit)) rejectQuery();
  const result: Record<string, string | number | boolean> = { page, pageSize: limit };
  for (const [key, choices] of [
    ['sort', ['order', 'name', 'updated']],
    ['task', PUBLISHED_MODEL_TASKS],
    ['input', PUBLISHED_MODEL_MODALITIES],
    ['output', PUBLISHED_MODEL_MODALITIES],
    ['capability', PUBLISHED_MODEL_CAPABILITIES],
  ] as const) {
    const value = query[key];
    if (value !== undefined) {
      if (!choices.some((candidate) => candidate === value)) rejectQuery();
      result[key] = key === 'sort' && value === 'name' ? 'title' : value;
    }
  }
  applyTextFilters(query, result);
  return { page, limit, values: result };
}

export function readPublishedModelsQuery(
  params: Record<string, string | string[] | undefined>,
): PublishedModelsQuery {
  if (Object.keys(params).some((key) => !allowed.has(key))) rejectQuery();
  const query: PublishedModelsQuery = {};
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) rejectQuery();
    Object.assign(query, { [key]: urlValue(key, value) });
  }
  normalizePublishedModelsQuery(query);
  return query;
}

function positive(value: number) {
  if (!Number.isSafeInteger(value) || value <= 0) rejectQuery();
  return value;
}

function rejectQuery(): never {
  throw new ContentReadError('rejected');
}

function urlValue(key: string, value: string) {
  if (key === 'search' || key === 'developer') return value.trim();
  if (key === 'ids') {
    if (value.length > 3699) rejectQuery();
    return normalizeIDs(value.split(','));
  }
  if (key === 'page' || key === 'limit') {
    if (!/^[1-9]\d*$/.test(value)) rejectQuery();
    return Number(value);
  }
  if (key === 'availableOnly') {
    if (value !== 'true' && value !== 'false') rejectQuery();
    return value === 'true';
  }
  return value;
}

function normalizeIDs(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) rejectQuery();
  const ids = value.map((entry: unknown) => {
    if (!isContentId(entry)) rejectQuery();
    return entry;
  });
  return [...new Set(ids)];
}

function applyTextFilters(
  query: PublishedModelsQuery,
  result: Record<string, string | number | boolean>,
) {
  if (query.category !== undefined) {
    if (
      typeof query.category !== 'string' ||
      query.category.length > 120 ||
      !modelCategoryKeyPattern.test(query.category)
    )
      rejectQuery();
    result.category = query.category;
  }
  if (query.developer !== undefined) {
    if (!isContentId(query.developer)) rejectQuery();
    result.developer = query.developer;
  }
  for (const key of ['search'] as const) {
    const value = query[key];
    if (value !== undefined) {
      if (
        typeof value !== 'string' ||
        !value.trim() ||
        value.trim().length > 120 ||
        hasControlCharacters(value.trim())
      )
        rejectQuery();
      result[key === 'search' ? 'q' : key] = value.trim();
    }
  }
  if (query.ids !== undefined) result.ids = normalizeIDs(query.ids).join(',');
}

function checkFilters(query: PublishedModelsQuery) {
  if (Object.keys(query).some((key) => !allowed.has(key))) rejectQuery();
  if (query.budget !== undefined && !['under1', '1to10', 'from10'].includes(query.budget))
    rejectQuery();
  if (query.availableOnly !== undefined && typeof query.availableOnly !== 'boolean') rejectQuery();
}
