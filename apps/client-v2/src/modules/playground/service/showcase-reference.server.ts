import 'server-only';
import { createHash } from 'node:crypto';
import { readContentOrigin } from '../../../lib/content/server';
import type { ModelShowcase, ShowcaseMedia } from '../../models';
import { ShowcaseError, type ShowcaseQuery } from './showcase-contract.server';
import { imageDimensions } from './showcase-image.server';
import { boundedBytes } from '../showcase-bytes';

export async function readShowcaseReference(
  query: ShowcaseQuery,
  signal: AbortSignal,
  read: (query: ShowcaseQuery, signal: AbortSignal) => Promise<{ showcase: ModelShowcase }>,
) {
  const { showcase } = await read(query, signal);
  const asset = referenceAsset(showcase, query.referenceId);
  const origin = readContentOrigin();
  if (!origin) throw new ShowcaseError(503, 'showcaseUnavailable');
  const response = await fetch(new URL(`/v1/public/media/${asset.bindingId}`, origin), {
    headers: { Accept: asset.mimeType, 'Accept-Language': query.locale },
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'manual',
    signal,
  });
  try {
    signal.throwIfAborted();
    validateResponse(response, asset);
    const bytes = await referenceBytes(response, asset, signal);
    return new Response(bytes, {
      headers: {
        'Content-Type': asset.mimeType,
        'Content-Length': String(bytes.length),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      },
    });
  } finally {
    if (!response.body?.locked) await response.body?.cancel().catch(() => {});
  }
}
function referenceAsset(showcase: ModelShowcase, referenceId?: string) {
  if (
    showcase.usage !== 'remix' ||
    !showcase.recipe ||
    !showcase.recipeHash ||
    !showcase.reuseNotice?.trim()
  )
    throw new ShowcaseError(422, 'showcasePreviewOnly');
  const reference = showcase.recipe.references.find((item) => item.id === referenceId);
  if (!reference) throw new ShowcaseError(404, 'showcaseNotFound');
  const asset = showcase.assets[reference.media];
  if (!asset) invalid();
  return asset;
}
function validateResponse(response: Response, asset: ShowcaseMedia) {
  if (response.status === 429)
    throw new ShowcaseError(
      429,
      'showcaseLimited',
      response.headers.get('Retry-After') ?? undefined,
    );
  if (response.status >= 500) throw new ShowcaseError(503, 'showcaseUnavailable');
  if (!response.ok) invalid();
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const length = response.headers.get('content-length');
  if (
    type !== asset.mimeType ||
    !['image/png', 'image/jpeg', 'image/webp'].includes(type) ||
    asset.bytes < 1 ||
    asset.bytes > 8 * 1024 * 1024
  )
    invalid();
  if (length !== null && (!/^\d+$/.test(length) || Number(length) !== asset.bytes)) invalid();
}
async function referenceBytes(response: Response, asset: ShowcaseMedia, signal: AbortSignal) {
  try {
    const bytes = await boundedBytes(response, asset.bytes, signal);
    if (
      bytes.length !== asset.bytes ||
      createHash('sha256').update(bytes).digest('hex') !== asset.digest
    )
      invalid();
    validateDimensions(bytes, asset);
    return bytes;
  } catch (error) {
    if (signal.aborted) throw error;
    return invalid();
  }
}
function validateDimensions(bytes: Uint8Array, asset: ShowcaseMedia) {
  const { width, height } = imageDimensions(bytes, asset.mimeType);
  if (width < 1 || height < 1 || width > 8192 || height > 8192 || width * height > 16777216)
    invalid();
  if (
    (asset.width !== null && width !== asset.width) ||
    (asset.height !== null && height !== asset.height)
  )
    invalid();
}
function invalid(): never {
  throw new ShowcaseError(502, 'showcaseReferenceInvalid');
}
