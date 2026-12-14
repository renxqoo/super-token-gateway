import { isRecord } from '../../../lib/validation';
import { createHash } from 'node:crypto';
import type { ModelShowcase } from '../showcase-contract';
import type { ModelExample } from '../../model-content';

export function showcaseViewFixture(input: Partial<ModelExample> = {}): ModelShowcase {
  const bindingId = '00000000-0000-4000-8000-000000000901';
  const posterId = '00000000-0000-4000-8000-000000000902';
  const mediaType = input.mediaType ?? 'image';

  return {
    id: '00000000-0000-4000-8000-000000000904',
    key: input.key ?? 'published',
    title: input.title ?? 'Published',
    description: input.description ?? '',
    mediaType,
    media: input.mediaUrl ? bindingId : null,
    poster: input.posterUrl ? posterId : null,
    alt: input.alt ?? input.title ?? 'Published',
    outputText: input.outputText ?? null,
    usage: 'preview',
    previewContext: { prompt: input.prompt ?? '', settings: input.settings ?? {} },
    recipe: null,
    recipeHash: null,
    reuseNotice: null,
    provenance: input.provenance,
    assets: {
      ...(input.mediaUrl
        ? {
            [bindingId]: asset(bindingId, input.mediaUrl, fixtureMime(mediaType)),
          }
        : {}),
      ...(input.posterUrl ? { [posterId]: asset(posterId, input.posterUrl, 'image/png') } : {}),
    },
  };
}

export function remixShowcaseFixture(
  recipe: NonNullable<ModelShowcase['recipe']>,
  input: Partial<ModelExample> = {},
) {
  const item = showcaseViewFixture({
    ...input,
    prompt: recipe.prompt,
    mediaType: recipe.operation.startsWith('image.') ? 'image' : 'video',
    mediaUrl: input.mediaUrl ?? 'https://cms.example/artwork.png',
  });
  return {
    ...item,
    usage: 'remix' as const,
    previewContext: null,
    recipe,
    recipeHash: recipeFingerprint(recipe),
    reuseNotice: 'Fixture reuse notice',
  };
}
function recipeFingerprint(recipe: NonNullable<ModelShowcase['recipe']>) {
  const source = {
    modelId: 'nano-banana-pro',
    operation: recipe.operation,
    prompt: recipe.prompt,
    settings: recipe.settings,
    references: [],
  };

  return createHash('sha256')
    .update(JSON.stringify(canonical(source)))
    .digest('hex');
}

function asset(id: string, url: string, mimeType: string) {
  return {
    bindingId: id,
    mediaDocumentId: '00000000-0000-4000-8000-000000000903',
    url,
    mimeType,
    bytes: 100,
    digest: 'a'.repeat(64),
    width: 800,
    height: 600,
    alt: '',
  };
}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (isRecord(value))
    return Object.fromEntries(
      Object.keys(value)
        .toSorted()
        .map((key) => [key, canonical(value[key])]),
    );
  return value;
}
function fixtureMime(kind: string) {
  if (kind === 'image') return 'image/png';
  return kind === 'video' ? 'video/mp4' : 'audio/mpeg';
}
