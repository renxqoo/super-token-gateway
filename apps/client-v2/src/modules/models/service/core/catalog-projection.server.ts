import 'server-only';
import { catalogPricing, catalogImagePricing, catalogVideoPricing } from './catalog-pricing.server';
import { catalogTextCachePrices, readOfficialTokenPrice } from './catalog-official-pricing.server';
import {
  projectVisualCapabilities,
  projectAudioCapabilities,
  supportsSpeech,
} from '../../../playground/catalog/server';
import {
  readPricingDisplay,
  readRequestReference,
  readSecondReference,
} from './video-quote.server';
import { projectDetailPriceGroups } from './detail-pricing.server';
import { isRecord, hasControlCharacters } from '../../../../lib/validation';
import { PublicQuoteError } from './public-quote-error.server';
import type { ModelCatalogDetail } from '../../model-catalog-contract';
function invalid(): never {
  throw new PublicQuoteError('invalid-response');
}
export function catalogIdentifier(value: unknown): string {
  if (!isCatalogModelId(value)) invalid();
  return value;
}

export function isCatalogModelId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value === value.trim() &&
    new TextEncoder().encode(value).length <= 255 &&
    !hasControlCharacters(value) &&
    !/[?#[\]\\]/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..')
  );
}
export function catalogData(value: unknown): Record<string, unknown> {
  if (!isRecord(value) || value.success === false || !isRecord(value.data)) invalid();
  return value.data;
}
export function projectCatalogModel(
  model: unknown,
  metadata: Record<string, unknown>,
): ModelCatalogDetail {
  const { data, modelName, endpoints, available } = readModelIdentity(model);
  const coreModel = { ...data, model_name: modelName };
  const kind = catalogKind(endpoints, data.generation_capabilities);
  const audioCapabilities = projectAudioCapabilities(data);
  const { pricing, videoPrices, structuredQuote } = projectPricing(coreModel, metadata, {
    kind,
    audio: Boolean(audioCapabilities?.operations.length),
  });
  const official = kind === 'text' ? readOfficialTokenPrice(data.official_price) : undefined;
  const mediaGeneration =
    kind === 'text' ? undefined : projectVisualCapabilities(data, modelName, kind);
  const videoDurations =
    mediaGeneration?.kind === 'video'
      ? [...new Set(mediaGeneration.specifications.flatMap((value) => value.durations))]
      : null;
  return {
    modelName,
    ...(data.display_name === undefined
      ? {}
      : { displayName: displayName(data.display_name, modelName) }),
    kind,
    available: available || Boolean(audioCapabilities?.operations.length),
    supportsChat: endpoints.includes('openai'),
    ...(supportsSpeech(data) ? { supportsSpeech: true } : {}),
    ...(audioCapabilities ? { audioCapabilities } : {}),
    rows: pricing.rows,
    priceGroups: projectDetailPriceGroups(
      pricing.rows,
      structuredQuote,
      kind === 'text' ? catalogTextCachePrices(coreModel, metadata) : [],
    ),
    summaries: pricing.summaries,
    directoryPrice: pricing.directoryPrice,
    pricingStatus: pricing.status,
    ...videoPrices,
    ...(videoDurations === null ? {} : { videoDurations }),
    ...(mediaGeneration === undefined ? {} : { mediaGeneration }),
    ...(official && { officialTokenPrice: official }),
    textQuote: pricing.textQuote,
  };
}
function projectPricing(
  model: Record<string, unknown> & { model_name: string },
  metadata: Record<string, unknown>,
  { kind, audio }: { kind: ModelCatalogDetail['kind']; audio: boolean },
) {
  if (kind !== 'video') {
    if (kind === 'image') {
      const quote = readPricingDisplay(model.pricing, model.task_model);
      if (quote)
        return {
          pricing: catalogImagePricing(quote, model, metadata),
          videoPrices: {},
          structuredQuote: quote,
        };
    }
    if (audio) {
      const quote = readPricingDisplay(
        model.pricing,
        model.task_model,
        readRequestReference(model.official_price),
      );
      if (quote)
        return {
          pricing: catalogVideoPricing(quote, false),
          videoPrices: {},
          structuredQuote: quote,
        };
    }
    return {
      pricing: catalogPricing(model, metadata, kind),
      videoPrices: {},
      structuredQuote: undefined,
    };
  }
  const videoQuote = readPricingDisplay(
    model.pricing,
    model.task_model,
    readSecondReference(model.official_price),
  );
  return {
    pricing: catalogVideoPricing(videoQuote),
    structuredQuote: videoQuote,
    videoPrices: videoQuote ? { videoQuote } : {},
  };
}
export function parseModelCatalogDetail(value: unknown): ModelCatalogDetail {
  const data = catalogData(value);
  return projectCatalogModel(data.model, data);
}
function readModelIdentity(model: unknown) {
  if (!isRecord(model)) invalid();
  const modelName = catalogIdentifier(model.model_name);
  const endpoints = model.supported_endpoint_types;
  const groups = model.enable_groups;
  if (
    !Array.isArray(endpoints) ||
    endpoints.some((value) => typeof value !== 'string') ||
    !Array.isArray(groups) ||
    groups.some((value) => typeof value !== 'string')
  )
    invalid();
  return {
    data: model,
    modelName,
    endpoints,
    available: groups.length > 0 && endpoints.length > 0,
  };
}

function catalogKind(endpoints: unknown[], capabilities: unknown): ModelCatalogDetail['kind'] {
  if (endpoints.includes('image-generation')) return 'image';
  if (endpoints.includes('openai-video')) return 'video';
  if (isRecord(capabilities) && capabilities.version === 1 && isRecord(capabilities.visual)) {
    const { kind } = capabilities.visual;
    if (kind === 'image' || kind === 'video') return kind;
  }
  return 'text';
}

function displayName(value: unknown, modelName: string): string {
  if (value === modelName) return modelName;
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value !== value.trim() ||
    new TextEncoder().encode(value).length > 128 ||
    hasControlCharacters(value)
  )
    invalid();
  return value;
}
