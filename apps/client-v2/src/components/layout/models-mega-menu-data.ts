import {
  creditUnitLabel,
  formatMicroCredits,
  formatQuoteCredits,
  isDecimalInteger,
} from '../../lib/credits';
import { isRecord } from '../../lib/validation';

export interface MegaMenuModel {
  slug: string;
  name: string;
  developer: string;
  categoryName: string;
  summary: string;
  coverUrl: string | null;
  logoUrl: string | null;
  priceText: string | null;
  discountPercent: number | null;
}

export interface MegaMenuSnapshot {
  models: MegaMenuModel[];
  counts: Record<string, number>;
  total: number;
}

export const MEGA_MENU_MODALITIES = [
  { key: 'directory', href: '/models' },
  { key: 'text', href: '/models?category=text' },
  { key: 'image', href: '/models?category=image' },
  { key: 'video', href: '/models?category=video' },
  { key: 'audio', href: '/models?category=audio' },
] as const;

export type ModalityKey = (typeof MEGA_MENU_MODALITIES)[number]['key'];

function normalizeDiscount(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const pct = value <= 1 ? value * 100 : value;
  return Math.round(pct * 10) / 10;
}

function formatUnit(unit: unknown) {
  if (unit === 'million_tokens') return '1M';
  if (unit === 'second') return 'sec';
  if (unit === 'image') return 'img';
  if (typeof unit === 'string' && unit.length > 0) return unit.replace(/_/g, ' ');
  return 'unit';
}

function extractDetailsCompactPrice(dir: Record<string, unknown>, locale: string) {
  if (dir.kind !== 'details' || !isRecord(dir.minimum)) return null;
  const { priceCredits, unit, unitQuantity } = dir.minimum;
  if (typeof priceCredits !== 'string' || !/^(0|[1-9]\d*)(\.\d+)?$/.test(priceCredits)) return null;
  const unitLabel = unit === 'token' && unitQuantity === '1000000' ? '1M' : formatUnit(unit);
  return {
    priceText: `${formatQuoteCredits(priceCredits, locale)} ${creditUnitLabel} / ${unitLabel}`,
    discount: normalizeDiscount(dir.discount),
  };
}

function extractCompactPrice(entry: Record<string, unknown>, locale: string) {
  if (entry.available === false) return { priceText: null, discount: null };
  if (isRecord(entry.directoryPrice)) {
    const details = extractDetailsCompactPrice(entry.directoryPrice, locale);
    if (details) return details;
  }
  if (Array.isArray(entry.summaries) && entry.summaries.length > 0) {
    const [first] = entry.summaries;
    if (isRecord(first) && isDecimalInteger(first.minimum)) {
      const amount = formatMicroCredits(first.minimum, locale, { trimTrailingZeros: true });
      const discount = first.discounted ? normalizeDiscount(first.discount) : null;
      return { priceText: `${amount} ${creditUnitLabel} / ${formatUnit(first.unit)}`, discount };
    }
  }
  return { priceText: null, discount: null };
}

function extractCategoryCounts(record: Record<string, unknown>) {
  const counts: Record<string, number> = {};
  if (!isRecord(record.facets) || !Array.isArray(record.facets.categories)) return counts;
  for (const entry of record.facets.categories) {
    if (isRecord(entry) && typeof entry.value === 'string' && typeof entry.count === 'number') {
      counts[entry.value] = entry.count;
    }
  }
  return counts;
}

export function extractCatalogPriceMap(record: Record<string, unknown>, locale = 'en-US') {
  const map = new Map<string, { priceText: string | null; discount: number | null }>();
  if (
    !isRecord(record.pricing) ||
    record.pricing.status !== 'available' ||
    !Array.isArray(record.pricing.models)
  ) {
    return map;
  }
  for (const item of record.pricing.models) {
    if (!isRecord(item) || typeof item.modelId !== 'string') continue;
    map.set(item.modelId, extractCompactPrice(item, locale));
  }
  return map;
}

export function extractCatalogPreviewMap(record: Record<string, unknown>) {
  const map = new Map<string, string>();
  if (!isRecord(record.previews)) return map;
  for (const [modelId, preview] of Object.entries(record.previews)) {
    if (!isRecord(preview)) continue;
    const { mediaType, url: mediaUrl, posterUrl } = preview;
    if (mediaType === 'image' && typeof mediaUrl === 'string') map.set(modelId, mediaUrl);
    else if (typeof posterUrl === 'string') map.set(modelId, posterUrl);
  }
  return map;
}

function readStr(record: Record<string, unknown>, key: string, fallback = '') {
  return typeof record[key] === 'string' ? record[key] : fallback;
}

function assetUrl(asset: unknown) {
  return isRecord(asset) && typeof asset.url === 'string' && asset.url ? asset.url : null;
}

function parseSingleDoc(
  doc: unknown,
  priceByModelId: Map<string, { priceText: string | null; discount: number | null }>,
  previewById: Map<string, string>,
): MegaMenuModel | null {
  if (!isRecord(doc) || typeof doc.slug !== 'string' || typeof doc.name !== 'string') return null;
  const docId = readStr(doc, 'id');
  const modelId = readStr(doc, 'modelId');
  const priceInfo = priceByModelId.get(modelId);
  const logo = assetUrl(doc.logo);
  const developerLogo = assetUrl(doc.developerLogo);
  const preview = previewById.get(docId) ?? previewById.get(modelId);
  const coverUrl = [preview, assetUrl(doc.cover)].find(
    (url) => url && url !== logo && url !== developerLogo,
  );
  return {
    slug: doc.slug,
    name: doc.name,
    developer: readStr(doc, 'developer'),
    categoryName:
      isRecord(doc.category) && typeof doc.category.name === 'string' ? doc.category.name : '',
    summary: readStr(doc, 'summary'),
    coverUrl: coverUrl ?? null,
    logoUrl: logo ?? developerLogo,
    priceText: priceInfo?.priceText ?? null,
    discountPercent: priceInfo?.discount ?? null,
  };
}

export function parseMegaMenuCatalog(payload: unknown, locale: string): MegaMenuSnapshot {
  if (!isRecord(payload)) return { models: [], counts: {}, total: 0 };
  const docs = Array.isArray(payload.docs) ? payload.docs : [];
  const counts = extractCategoryCounts(payload);
  const priceByModelId = extractCatalogPriceMap(payload, locale);
  const previewById = extractCatalogPreviewMap(payload);
  const models: MegaMenuModel[] = [];

  for (const doc of docs) {
    const parsed = parseSingleDoc(doc, priceByModelId, previewById);
    if (parsed) models.push(parsed);
  }
  const total = typeof payload.totalDocs === 'number' ? payload.totalDocs : models.length;
  return { models, counts, total };
}
