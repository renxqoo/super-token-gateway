import 'server-only';
import { parseContentMedia } from '../../../../lib/content/server';
import type { ModelShowcase, ShowcaseMedia } from '../../showcase-contract';
import { publicShowcaseSchema } from '../../showcase-schema';
import { parseReferenceValues } from './parse-reference-values.server';
import { invalidModel, list, nullableLink } from './model-values.server';
import type { PublicModelShowcase } from '../../../../lib/content/model-contracts.generated';

export function parseModelShowcase(
  value: unknown,
  media: Record<string, unknown>,
  preview: boolean,
): ModelShowcase[] {
  const items = list(value, (entry) => parseItem(entry, media, preview), 100);
  if (
    new Set(items.map((item) => item.id)).size !== items.length ||
    new Set(items.map((item) => item.key)).size !== items.length
  )
    invalidModel();
  return items;
}
function parseItem(
  entry: unknown,
  media: Record<string, unknown>,
  preview: boolean,
): ModelShowcase {
  const parsed = publicShowcaseSchema.safeParse(entry);
  if (!parsed.success) invalidModel();
  const source = parsed.data;
  const assets: Record<string, ShowcaseMedia> = {};
  function binding(id: string | null, suffix: string) {
    if (id === null) return null;
    const asset = parseContentMedia(media[`showcase.${source.id}.${suffix}`], preview);
    if (
      asset.bindingId !== id ||
      (assets[id] && JSON.stringify(assets[id]) !== JSON.stringify(asset))
    )
      invalidModel();
    assets[id] = asset;
    return asset;
  }
  validateOutput(
    source.mediaType,
    binding(source.media, 'media'),
    binding(source.poster, 'poster'),
  );
  for (const reference of source.recipe?.references ?? [])
    validateReference(binding(reference.media, `recipe.references.${reference.id}.media`));
  return {
    ...source,
    assets,
    previewContext: parseContext(source.previewContext),
    provenance: parseProvenance(source.provenance),
  };
}
function validateOutput(type: string, output: ShowcaseMedia | null, poster: ShowcaseMedia | null) {
  if (
    ['image', 'video', 'audio'].includes(type)
      ? !output?.mimeType.startsWith(`${type}/`)
      : output !== null
  )
    invalidModel();
  if (poster && !poster.mimeType.startsWith('image/')) invalidModel();
}
function validateReference(asset: ShowcaseMedia | null) {
  if (
    !asset ||
    !['image/png', 'image/jpeg', 'image/webp'].includes(asset.mimeType) ||
    asset.bytes > 8 * 1024 * 1024 ||
    asset.bytes < 1
  )
    invalidModel();
  if (
    (asset.width !== null && asset.width > 8192) ||
    (asset.height !== null && asset.height > 8192) ||
    (asset.width !== null && asset.height !== null && asset.width * asset.height > 16777216)
  )
    invalidModel();
}
function parseContext(context: PublicModelShowcase['previewContext']) {
  if (!context) return null;
  return {
    prompt: context.prompt,
    settings: context.settings === null ? null : parseReferenceValues(context.settings),
  };
}
function parseProvenance(source: PublicModelShowcase['provenance']) {
  if (source.sourceUrl) nullableLink(source.sourceUrl);
  return source.kind && source.sourceLabel
    ? {
        kind: source.kind,
        sourceLabel: source.sourceLabel,
        sourceUrl: source.sourceUrl ?? undefined,
        createdAt: source.createdAt ?? undefined,
      }
    : undefined;
}
