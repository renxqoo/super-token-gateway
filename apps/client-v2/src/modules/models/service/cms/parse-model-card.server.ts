import 'server-only';
import { hasControlCharacters } from '../../../../lib/validation';
import { isContentId } from '../../../../lib/content/content-id';
import { parseContentMedia } from '../../../../lib/content/server';
import type { PublishedModelCard } from '../../published-model-contract';
import {
  record,
  text,
  choices,
  choice,
  nullableNumber,
  nullableText,
  nullableLink,
  timestamp,
  modelSlug,
  invalidModel,
  list,
} from './model-values.server';
import {
  PUBLISHED_MODEL_CAPABILITIES,
  PUBLISHED_MODEL_MODALITIES,
  PUBLISHED_MODEL_TASKS,
  PUBLISHED_MODEL_KINDS,
  modelCategoryKeyPattern,
} from '../../published-model-contract';

export function parseModelCard(
  value: unknown,
  preview = false,
  detail = false,
): PublishedModelCard {
  const card = record(value);
  if (!isContentId(card.id) || !isContentId(card.versionId)) invalidModel();
  const capabilities = record(card.technicalCapabilities);
  const specificationGroups = record(card.specifications);
  const specifications =
    specificationGroups.text === undefined ? {} : record(specificationGroups.text);
  validateCardFields(card, detail);
  const developer = card.developer === null ? null : record(card.developer);
  if (developer !== null && !isContentId(developer.id)) invalidModel();
  const modelId = parseModelId(card.modelId);

  return {
    id: card.id,
    modelId,
    slug: modelSlug(card.slug),
    name: text(card.title, 256),
    developer: developer === null ? '' : text(developer.title, 256),
    tags: parseTags(card.tags),
    summary: text(card.summary, 2000),
    tasks: choices(capabilities.tasks, PUBLISHED_MODEL_TASKS),
    inputModalities: choices(capabilities.inputs, PUBLISHED_MODEL_MODALITIES),
    outputModalities: choices(capabilities.outputs, [...PUBLISHED_MODEL_MODALITIES, 'vector']),
    capabilities: choices(capabilities.features, PUBLISHED_MODEL_CAPABILITIES),
    specifications: modelSpecifications(specifications, specificationGroups),
    logo: card.logo === null ? null : parseContentMedia(card.logo, preview),
    cover: parseModelImage(card.cover, preview),
    developerLogo:
      developer === null || developer.logo === null
        ? null
        : parseContentMedia(developer.logo, preview),
    developerId: developer ? text(developer.id) : null,
    preview: parsePreview(card, preview),
    contentUpdatedAt: timestamp(card.updatedAt),
    revision: card.versionId,
    ...parseCategory(card),
  };
}

function parseTags(value: unknown) {
  return list(value, (entry) => {
    const tag = record(entry);
    if (!isContentId(tag.id)) invalidModel();
    return {
      id: tag.id,
      key: text(tag.key, 120),
      name: text(tag.name, 128),
      description: nullableText(tag.description),
    };
  });
}

export function parseCategory(card: Record<string, unknown>) {
  const category = record(card.category);
  if (
    !isContentId(category.id) ||
    Object.keys(category).some((key) => !['id', 'key', 'name'].includes(key))
  )
    invalidModel();
  return {
    category: { id: category.id, key: categoryKey(category.key), name: text(category.name, 128) },
    modelKind: choice(card.modelKind, PUBLISHED_MODEL_KINDS),
  };
}
function categoryKey(value: unknown) {
  const key = text(value, 120);
  if (!modelCategoryKeyPattern.test(key)) invalidModel();
  return key;
}

function parseModelId(value: unknown) {
  const modelId = text(value, 200);
  if (
    new TextEncoder().encode(modelId).length > 200 ||
    modelId !== modelId.trim() ||
    hasControlCharacters(modelId)
  )
    invalidModel();
  return modelId;
}
function modelSpecifications(value: Record<string, unknown>, groups: Record<string, unknown>) {
  return {
    ...mediaSpecifications(groups),
    contextWindowTokens: nullableNumber(value.contextWindowTokens ?? null, true),
    maxOutputTokens: nullableNumber(value.maxOutputTokens ?? null, true),
    parameterCountBillions: nullableNumber(value.parameterCountBillions ?? null),
    licenseName: nullableText(value.licenseName ?? null),
    licenseUrl: nullableLink(value.licenseUrl ?? null),
  };
}

export function parseModelImage(value: unknown, preview: boolean) {
  if (value === null) return null;
  const asset = parseContentMedia(value, preview);
  if (!asset.mimeType.startsWith('image/')) invalidModel();
  return asset;
}

function parsePreview(card: Record<string, unknown>, preview: boolean) {
  const visual = card.preview === null ? null : record(card.preview);
  const image = visual ? parseModelImage(visual.image, preview) : null;
  const playback =
    visual && visual.playback !== null ? parseContentMedia(visual.playback, preview) : null;
  if ((visual && !image) || (playback && playback.mimeType !== 'video/mp4')) invalidModel();
  return visual && image
    ? {
        image,
        playback,
        alt: typeof visual.alt === 'string' ? visual.alt : invalidModel(),
        source: text(visual.source),
      }
    : null;
}

function mediaSpecifications(groups: Record<string, unknown>) {
  const image = record(groups.image ?? {}),
    video = record(groups.video ?? {}),
    audio = record(groups.audio ?? {});
  const maximum = nullableText(image.maxResolution ?? null);
  return {
    maxImagesPerRequest: nullableNumber(image.maxImagesPerRequest ?? null, true),
    videoMaxResolution: nullableText(video.maxResolution ?? null),
    videoMaxDurationSeconds: nullableNumber(video.maxDurationSeconds ?? null),
    ...embeddingSpecs(groups.embedding),
    sampleRateHz: nullableNumber(audio.sampleRateHz ?? null, true),
    audioMaxDurationSeconds:
      audio.maxDurationSeconds === 0 ? 0 : nullableNumber(audio.maxDurationSeconds ?? null),
    languages: list(audio.languages ?? [], (item) => text(item, 64), 256),
    ...(maximum ? { imageMaxResolution: maximum } : {}),
  };
}

function validateCardFields(card: Record<string, unknown>, detail: boolean) {
  const fields = [
    'id',
    'versionId',
    'modelId',
    'slug',
    'title',
    'summary',
    'category',
    'modelKind',
    'contentLocales',
    'developer',
    'family',
    'tags',
    'version',
    'versionKind',
    'releaseDate',
    'officialUrl',
    'technicalCapabilities',
    'specifications',
    'preview',
    'cover',
    'logo',
    'updatedAt',
  ];
  if (detail)
    fields.push(
      'requestExamples',
      'integrationGuide',
      'specificationRows',
      'parameterReference',
      'content',
      'showcase',
      'presentation',
      'media',
      'relations',
      'seo',
      'translations',
    );
  if (Object.keys(card).some((key) => !fields.includes(key))) invalidModel();
}

function embeddingSpecs(value: unknown) {
  const embedding = record(value ?? {});
  return {
    dimensions: nullableNumber(embedding.dimensions ?? null, true),
    maxInputTokens: nullableNumber(embedding.maxInputTokens ?? null, true),
  };
}
