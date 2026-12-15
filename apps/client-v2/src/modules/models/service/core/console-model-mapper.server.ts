import 'server-only';
import { asText } from '../../../../lib/console-api/atoms';
import { isRecord } from '../../../../lib/validation';
import type { ModelCatalogDetail } from '../../model-catalog-contract';
import type { CoreModelQuote } from '../../model-runtime-contract';
import { readOfficialTokenPrice } from './catalog-official-pricing.server';
import { buildConsolePricingBundle, type RatePair } from './console-model-pricing.server';
import { projectDetailPriceGroups } from './detail-pricing.server';

const videoOps = new Set(['videos', 'video']);
const imageOps = new Set(['images', 'image_edits', 'image']);
const audioOps = new Set(['speech', 'transcription', 'translation', 'music', 'audio']);
const chatOps = new Set([
  'chat',
  'responses',
  'messages',
  'gemini',
  'completions',
  'chat.completions',
  'gemini.generate',
]);

function inferKind(operations: string[]): 'text' | 'image' | 'video' {
  if (
    operations.some((op) => videoOps.has(op) || op.startsWith('videos.') || op.startsWith('video.'))
  ) {
    return 'video';
  }
  if (
    operations.some((op) => imageOps.has(op) || op.startsWith('images.') || op.startsWith('image.'))
  ) {
    return 'image';
  }
  return 'text';
}

function isAudioModel(operations: string[]): boolean {
  return operations.some((op) => audioOps.has(op) || op.startsWith('audio.'));
}

function readSupportsChat(kind: 'text' | 'image' | 'video', operations: string[]): boolean {
  if (kind !== 'text') return false;
  return operations.length === 0 || operations.some((op) => chatOps.has(op));
}

function firstRecord(candidates: unknown[]): Record<string, unknown> {
  for (const item of candidates) {
    if (isRecord(item)) return item;
  }
  return {};
}

function readRatePair(
  raw: Record<string, unknown>,
  pricingObj: Record<string, unknown> | null,
  marketPrice: Record<string, unknown> | null,
): RatePair {
  return {
    effective: firstRecord([
      pricingObj?.effective_rates,
      pricingObj?.list_rates,
      raw.effective_rates,
      raw.rates,
      raw.list_rates,
      marketPrice?.rates,
    ]),
    list: firstRecord([pricingObj?.list_rates, raw.list_rates]),
  };
}

function readCurrency(
  raw: Record<string, unknown>,
  pricingObj: Record<string, unknown> | null,
  marketPrice: Record<string, unknown> | null,
): string {
  return asText(
    pricingObj?.currency ?? raw.currency ?? raw.effective_currency ?? marketPrice?.currency,
    'USD',
  ).toUpperCase();
}

function readDisplayName(raw: Record<string, unknown>): string | undefined {
  return typeof raw.display_name === 'string' && raw.display_name.trim()
    ? raw.display_name
    : undefined;
}

function readOperations(raw: Record<string, unknown>): string[] {
  return Array.isArray(raw.operations)
    ? raw.operations.filter((item): item is string => typeof item === 'string')
    : [];
}

export function readConsoleModelAliases(raw: unknown): string[] {
  if (!isRecord(raw) || typeof raw.name !== 'string' || !raw.name) return [];
  const ids = new Set<string>([raw.name]);
  const meta = isRecord(raw.catalog_metadata) ? raw.catalog_metadata : null;
  if (meta && typeof meta.cms_model_id === 'string' && meta.cms_model_id.trim()) {
    ids.add(meta.cms_model_id.trim());
  }
  if (meta && Array.isArray(meta.aliases)) {
    for (const entry of meta.aliases) {
      if (typeof entry === 'string' && entry.trim()) ids.add(entry.trim());
    }
  }
  return [...ids];
}

export function consoleModelToCatalogDetail(raw: unknown): ModelCatalogDetail | null {
  if (!isRecord(raw) || typeof raw.name !== 'string' || !raw.name) return null;
  const modelName = raw.name;
  const displayName = readDisplayName(raw);
  const operations = readOperations(raw);
  const kind = inferKind(operations);
  const audio = isAudioModel(operations);
  const available = raw.enabled !== false;
  const pricingObj = isRecord(raw.pricing) ? raw.pricing : null;
  const marketPrice = isRecord(raw.market_price) ? raw.market_price : null;
  const pricing = buildConsolePricingBundle(
    raw,
    { modelName, kind, audio, available, currency: readCurrency(raw, pricingObj, marketPrice) },
    readRatePair(raw, pricingObj, marketPrice),
  );
  const meta = isRecord(raw.catalog_metadata) ? raw.catalog_metadata : null;
  const officialTokenPrice = kind === 'text' ? readOfficialTokenPrice(meta?.official_price) : null;
  return {
    modelName,
    ...(displayName ? { displayName } : {}),
    kind,
    available,
    ...(readSupportsChat(kind, operations) ? { supportsChat: true } : {}),
    ...(audio ? { supportsSpeech: true } : {}),
    rows: pricing.rows,
    priceGroups: projectDetailPriceGroups(pricing.rows, undefined, pricing.cachePrices),
    pricingStatus: pricing.rows.length > 0 ? 'available' : 'unavailable',
    summaries: pricing.summaries,
    directoryPrice: pricing.directoryPrice,
    ...(officialTokenPrice ? { officialTokenPrice } : {}),
    textQuote: pricing.textQuote,
  };
}

export function consoleModelToQuote(raw: unknown): CoreModelQuote | null {
  const detail = consoleModelToCatalogDetail(raw);
  return detail?.textQuote ?? null;
}
