import { isCmsModelAssetPath } from './cms-media-path';
import { isModelContentSlug, isModelLocale } from './content-paths';
import { PRICING_UNIT_CODES } from './model-page-types';
import type { ModelPageContent, PlaygroundField, PlaygroundValue } from './model-page-types';
import { isPlaygroundKey, isPlaygroundValue } from './playground-json';
import { isRecord } from '../../lib/validation';
import { parseVariantInputConstraints, validateVariantInputConstraints } from './variant-inputs';

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('Invalid CMS content');
  return value;
}
function string(value: unknown, max = 50_000) {
  if (typeof value !== 'string' || value.length > max) throw new Error('Invalid CMS text');
  return value;
}
function number(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Invalid CMS number');
  return value;
}
function boolean(value: unknown) {
  if (typeof value !== 'boolean') throw new Error('Invalid CMS flag');
  return value;
}
function choice<const T extends string>(value: unknown, options: readonly T[]): T {
  const match = options.find((option) => option === value);
  if (match === undefined) throw new Error('Invalid CMS option');
  return match;
}
function list<T>(value: unknown, parse: (item: Record<string, unknown>) => T): T[] {
  if (!Array.isArray(value) || value.length > 200) throw new Error('Invalid CMS list');
  return value.map((item) => parse(record(item)));
}
function optionalString(value: unknown, max = 50_000) {
  return value == null ? undefined : string(value, max);
}
function optionalNumber(value: unknown) {
  return value == null ? undefined : number(value);
}
function url(value: unknown) {
  const result = string(value);
  const parsed = new URL(result);
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password)
    throw new Error('Invalid CMS URL');
  return result;
}
function optionalUrl(value: unknown) {
  return value == null || value === '' ? undefined : url(value);
}
function optionalAssetUrl(value: unknown) {
  if (
    typeof value === 'string' &&
    (isCmsModelAssetPath(value) || /^\/api\/content-preview\/media\/[a-f0-9-]{36}$/.test(value))
  )
    return value;
  return optionalUrl(value);
}
function optionalDocsUrl(value: unknown) {
  const match =
    typeof value === 'string'
      ? /^\/([^/]+)\/models\/([^/#?]+)#model-integration$/.exec(value)
      : null;
  if (match && isModelLocale(match[1]) && isModelContentSlug(match[2])) return match[0];
  return optionalUrl(value);
}
function provenance(value: unknown) {
  const item = value == null ? undefined : record(value);
  return item
    ? {
        kind: choice(item.kind, ['illustration', 'model-output']),
        sourceLabel: string(item.sourceLabel),
        sourceUrl: optionalUrl(item.sourceUrl),
        createdAt: optionalString(item.createdAt),
      }
    : undefined;
}
function content(value: Record<string, unknown>) {
  return { title: string(value.title), body: string(value.body) };
}
function playgroundValue(value: unknown): PlaygroundValue {
  if (!isPlaygroundValue(value)) throw new Error('Invalid CMS playground value');
  return value;
}
function playgroundSettings(value: unknown) {
  return Object.fromEntries(
    Object.entries(record(value)).map(([key, item]) => {
      if (!isPlaygroundKey(key)) throw new Error('Invalid CMS input key');
      return [key, playgroundValue(item)];
    }),
  );
}
function field(value: Record<string, unknown>): PlaygroundField {
  const name = string(value.name);
  if (!/^[a-zA-Z][a-zA-Z0-9_]{0,99}$/.test(name) || !isPlaygroundKey(name))
    throw new Error('Invalid CMS field');
  const result: PlaygroundField = {
    name,
    label: string(value.label),
    type: choice(value.type, [
      'textarea',
      'text',
      'select',
      'number',
      'boolean',
      'url',
      'array',
      'object',
    ]),
    required: boolean(value.required),
    placeholder: optionalString(value.placeholder),
    description: optionalString(value.description, 2000),
    defaultValue: value.defaultValue == null ? undefined : playgroundValue(value.defaultValue),
    options:
      value.options == null
        ? undefined
        : list(value.options, (option) => ({
            label: string(option.label),
            value: string(option.value),
          })),
    min: optionalNumber(value.min),
    max: optionalNumber(value.max),
    step: optionalNumber(value.step),
  };
  if (
    ((result.type === 'array' || result.type === 'object') &&
      (result.step !== undefined ||
        [result.min, result.max].some(
          (bound) => bound !== undefined && (!Number.isInteger(bound) || bound < 0),
        ))) ||
    (result.step !== undefined && result.step <= 0) ||
    (result.min !== undefined && result.max !== undefined && result.min > result.max)
  )
    throw new Error('Invalid CMS range');
  return result;
}

function identity(page: Record<string, unknown>) {
  if (page.schemaVersion !== 1 || !isModelContentSlug(page.slug) || !isModelLocale(page.locale))
    throw new Error('Invalid CMS page identity');
  return {
    schemaVersion: 1 as const,
    id: string(page.id),
    translationKey: string(page.translationKey),
    slug: page.slug,
    locale: page.locale,
    modelName: string(page.modelName),
    modelId: string(page.modelId),
    developer: string(page.developer),
    category: choice(page.category, ['image', 'video', 'text', 'audio', 'multimodal']),
    serviceStatus: choice(page.serviceStatus, [
      'reference',
      'coming-soon',
      'available',
      'deprecated',
    ]),
    statusNote: string(page.statusNote),
  };
}

function pageCopy(page: Record<string, unknown>) {
  const hero = record(page.hero);
  const integration = record(page.integration);
  return {
    hero: {
      title: string(hero.title),
      summary: string(hero.summary),
      badges: list(hero.badges, (badge) => ({ label: string(badge.label) })),
    },
    overview: content(record(page.overview)),
    highlights: list(page.highlights, content),
    useCases: list(page.useCases, content),
    limitations: list(page.limitations, content),
    specifications: list(page.specifications, (item) => ({
      label: string(item.label),
      value: string(item.value),
    })),
    integration: {
      title: string(integration.title),
      body: string(integration.body),
      docsUrl: optionalDocsUrl(integration.docsUrl),
      steps: list(integration.steps, content),
    },
    faq: list(page.faq, (faq) => ({ question: string(faq.question), answer: string(faq.answer) })),
  };
}

function modelConfiguration(page: Record<string, unknown>) {
  const playground = record(page.playground);
  return {
    variants: list(page.variants, (variant) => ({
      key: string(variant.key),
      label: string(variant.label),
      modelId: string(variant.modelId),
      description: string(variant.description),
      inputConstraints: parseVariantInputConstraints(variant.inputConstraints),
    })),
    defaultVariantKey: string(page.defaultVariantKey),
    examples: list(page.examples, (example) => ({
      key: string(example.key),
      variantKey: optionalString(example.variantKey),
      title: string(example.title),
      description: string(example.description),
      prompt: string(example.prompt),
      mediaType: choice(example.mediaType, ['image', 'video', 'audio', 'text', 'none']),
      mediaUrl: optionalAssetUrl(example.mediaUrl),
      posterUrl: optionalAssetUrl(example.posterUrl),
      alt: optionalString(example.alt),
      outputText: optionalString(example.outputText, 100_000),
      provenance: provenance(example.provenance),
      settings: playgroundSettings(example.settings),
    })),
    playground: {
      profileId: string(playground.profileId),
      taskLabel: string(playground.taskLabel),
      fields: list(playground.fields, field),
      defaultExampleKey: optionalString(playground.defaultExampleKey),
    },
  };
}

function parsePricing(value: unknown) {
  const pricing = record(value);
  return {
    kind: choice(pricing.kind, ['unconfirmed', 'reference', 'own-confirmed']),
    discountPercent: optionalNumber(pricing.discountPercent),
    note: string(pricing.note),
    rows: list(pricing.rows, (row) => ({
      label: string(row.label),
      sourceLabel: optionalString(row.sourceLabel),
      sourceUrl: optionalUrl(row.sourceUrl),
      observedAt: optionalString(row.observedAt),
      variantKey: optionalString(row.variantKey),
      amount: number(row.amount),
      listAmount: optionalNumber(row.listAmount),
      currency: string(row.currency),
      unitCode: choice(row.unitCode, PRICING_UNIT_CODES),
      unit: string(row.unit),
      unitQuantity: number(row.unitQuantity),
      conditions: string(row.conditions),
    })),
    sourceLabel: optionalString(pricing.sourceLabel),
    sourceUrl: optionalUrl(pricing.sourceUrl),
    observedAt: optionalString(pricing.observedAt),
  };
}

function publishing(page: Record<string, unknown>) {
  const seo = record(page.seo);
  return {
    relatedModels: list(page.relatedModels, (related) => {
      if (!isModelContentSlug(related.slug)) throw new Error('Invalid CMS related page');
      return {
        slug: related.slug,
        label: string(related.label),
        description: string(related.description),
      };
    }),
    publicSources: list(page.publicSources, (source) => ({
      label: string(source.label),
      url: url(source.url),
      checkedAt: string(source.checkedAt),
    })),
    seo: {
      title: string(seo.title),
      description: string(seo.description),
      noindex: boolean(seo.noindex),
      imageUrl: optionalAssetUrl(seo.imageUrl),
    },
    updatedAt: string(page.updatedAt),
    publishedTranslations: list(page.publishedTranslations, (translation) => {
      if (!isModelLocale(translation.locale) || !isModelContentSlug(translation.slug))
        throw new Error('Invalid CMS translation');
      return { locale: translation.locale, slug: translation.slug };
    }),
  };
}

function validatePriceSource(row: ModelPageContent['pricing']['rows'][number]) {
  const hasSource =
    row.sourceLabel !== undefined || row.sourceUrl !== undefined || row.observedAt !== undefined;
  if (!hasSource) return;
  if (!row.sourceLabel?.trim() || !row.sourceUrl || !row.observedAt)
    throw new Error('Invalid CMS pricing source');
  if (!Number.isFinite(Date.parse(row.observedAt))) throw new Error('Invalid CMS pricing source');
}

function validatePriceRow(row: ModelPageContent['pricing']['rows'][number], discounted: boolean) {
  validatePriceSource(row);
  if (
    row.amount < 0 ||
    row.unitQuantity <= 0 ||
    (row.listAmount !== undefined && row.listAmount < 0)
  )
    throw new Error('Invalid CMS model contract');
  if (
    discounted &&
    (row.listAmount === undefined || Math.abs(row.amount - row.listAmount * 0.9) > 1e-9)
  )
    throw new Error('Invalid CMS model contract');
}

function validatePrices(pricing: ModelPageContent['pricing']) {
  for (const row of pricing.rows) validatePriceRow(row, pricing.discountPercent !== undefined);
  if (pricing.discountPercent !== undefined && pricing.discountPercent !== 10)
    throw new Error('Invalid CMS model contract');
  if (pricing.kind === 'unconfirmed' && pricing.rows.length > 0)
    throw new Error('Invalid CMS model contract');
  if (
    (pricing.kind === 'reference' || pricing.rows.length > 0) &&
    (!pricing.sourceLabel || !pricing.sourceUrl || !pricing.observedAt)
  )
    throw new Error('Invalid CMS model contract');
}

function validatePublishedContract(result: ModelPageContent) {
  validatePrices(result.pricing);
  if (
    (result.variants.length === 0
      ? result.defaultVariantKey !== ''
      : !result.variants.some((variant) => variant.key === result.defaultVariantKey)) ||
    new Set(result.playground.fields.map((item) => item.name)).size !==
      result.playground.fields.length
  )
    throw new Error('Invalid CMS model contract');
  for (const example of result.examples) {
    if (
      example.variantKey &&
      !result.variants.some((variant) => variant.key === example.variantKey)
    )
      throw new Error('Invalid CMS model contract');
    if (example.mediaType === 'text' && (!example.outputText?.trim() || example.mediaUrl))
      throw new Error('Invalid CMS model contract');
  }
}

export function parseModelPageContent(input: unknown, preview = false): ModelPageContent {
  const page = record(input);
  const result: ModelPageContent = {
    ...identity(page),
    ...pageCopy(page),
    ...modelConfiguration(page),
    pricing: parsePricing(page.pricing),
    ...publishing(page),
  };
  validateVariantInputConstraints(result);
  if (!preview) validatePublishedContract(result);
  return result;
}
