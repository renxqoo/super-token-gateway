import labels from './command-palette-labels.json';
import { isRecord } from '../../lib/validation';
import { extractCatalogPreviewMap, extractCatalogPriceMap } from './models-mega-menu-data';

export type ScopeFilter = 'all' | 'models' | 'docs' | 'tools' | 'pricing';

export interface PaletteModel {
  slug: string;
  modelId: string;
  name: string;
  developer: string;
  categoryName: string;
  coverUrl: string | null;
  priceText: string | null;
  discountPercent: number | null;
}

export interface QuickJumpItem {
  id: string;
  title: string;
  subtitle: string;
  aliases: string;
  href: string;
  external?: boolean;
  scope: Exclude<ScopeFilter, 'all' | 'models'>;
  icon: 'terminal' | 'code' | 'sparkles' | 'key' | 'pricing' | 'docs';
}

export function paletteLabels(locale: string) {
  const messages: Record<string, typeof labels.en> = labels;
  return messages[locale] ?? messages[locale.split('-')[0]] ?? labels.en;
}
export function buildQuickJumps(locale: string, docs?: string): QuickJumpItem[] {
  const copy = paletteLabels(locale);
  return [
    {
      id: 'console-keys',
      title: copy.keys,
      subtitle: '/console/keys',
      href: '/console/keys',
      scope: 'docs',
      icon: 'key',
      aliases: 'api key keys api-key',
    },
    ...(docs
      ? [
          {
            id: 'api-docs',
            title: copy.documentation,
            subtitle: docs,
            href: docs,
            external: true,
            scope: 'docs',
            icon: 'docs',
            aliases: 'docs documentation sdk',
          } satisfies QuickJumpItem,
        ]
      : []),
    {
      id: 'pricing',
      title: copy.pricing,
      subtitle: '/pricing',
      href: '/pricing',
      scope: 'pricing',
      icon: 'pricing',
      aliases: 'pricing rates',
    },
    ...toolJumps(copy.create),
  ];
}
function toolJumps(create: string): QuickJumpItem[] {
  return [
    {
      id: 'coding-agents',
      title: 'Claude Code & OpenAI Codex',
      subtitle: '/coding-agents',
      href: '/coding-agents',
      scope: 'tools',
      icon: 'code',
      aliases: 'agent tools',
    },
    {
      id: 'cli-mcp',
      title: 'OneAster CLI & MCP',
      subtitle: '/cli-mcp',
      href: '/cli-mcp',
      scope: 'tools',
      icon: 'terminal',
      aliases: 'remote mcp server',
    },
    {
      id: 'creative-hub',
      title: create,
      subtitle: '/create',
      href: '/create',
      scope: 'tools',
      icon: 'sparkles',
      aliases: 'creative hub',
    },
  ];
}

function readStringField(record: Record<string, unknown>, key: string, fallback = '') {
  const value = record[key];
  return typeof value === 'string' ? value : fallback;
}

function resolveDocCover(
  doc: Record<string, unknown>,
  modelId: string,
  previewMap: Map<string, string>,
) {
  const docId = readStringField(doc, 'id');
  const fromPreview = (docId ? previewMap.get(docId) : undefined) ?? previewMap.get(modelId);
  if (fromPreview) return fromPreview;
  return isRecord(doc.cover) && typeof doc.cover.url === 'string' ? doc.cover.url : null;
}

function parsePaletteDoc(
  doc: unknown,
  priceMap: Map<string, { priceText: string | null; discount: number | null }>,
  previewMap: Map<string, string>,
): PaletteModel | null {
  if (!isRecord(doc) || typeof doc.slug !== 'string' || typeof doc.name !== 'string') return null;
  const modelId = readStringField(doc, 'modelId', doc.slug);
  const priceInfo = priceMap.get(modelId);
  return {
    slug: doc.slug,
    modelId,
    name: doc.name,
    developer: readStringField(doc, 'developer'),
    categoryName:
      isRecord(doc.category) && typeof doc.category.name === 'string' ? doc.category.name : '',
    coverUrl: resolveDocCover(doc, modelId, previewMap),
    priceText: priceInfo?.priceText ?? null,
    discountPercent: priceInfo?.discount ?? null,
  };
}

export function parsePaletteModels(payload: unknown): {
  models: PaletteModel[];
  totalDocs: number | null;
} {
  if (!isRecord(payload)) return { models: [], totalDocs: null };
  const docs = Array.isArray(payload.docs) ? payload.docs : [];
  const priceMap = extractCatalogPriceMap(payload);
  const previewMap = extractCatalogPreviewMap(payload);
  const models = docs
    .map((doc) => parsePaletteDoc(doc, priceMap, previewMap))
    .filter((entry): entry is PaletteModel => entry !== null);
  return {
    models,
    totalDocs: typeof payload.totalDocs === 'number' ? payload.totalDocs : null,
  };
}
