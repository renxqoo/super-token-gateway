import 'server-only';
import { isRecord } from '../validation';
import { ContentReadError } from './content-error';
import { readContentOrigin } from './content-config.server';
import { isContentId } from './content-id';
import { isContentTimestamp } from './content-timestamp';

function mediaUrl(value: string, input: { bindingId: string; origin: string; preview: boolean }) {
  const { bindingId, origin, preview } = input;
  if (value === `/v1/public/media/${bindingId}`) return new URL(value, origin).href;
  if (preview && value === `/v1/preview/media/${bindingId}`)
    return `/api/content-preview/media/${bindingId}`;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ContentReadError('invalid-response');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash)
    throw new ContentReadError('invalid-response');
  return url.href;
}

export function parseContentMedia(value: unknown, preview = false) {
  if (
    !isRecord(value) ||
    !isContentId(value.bindingId) ||
    !isContentId(value.mediaDocumentId) ||
    typeof value.url !== 'string' ||
    (value.urlExpiresAt !== undefined && !isContentTimestamp(value.urlExpiresAt)) ||
    !validMetadata(value)
  )
    throw new ContentReadError('invalid-response');
  const origin = readContentOrigin();
  if (!origin) throw new ContentReadError('configuration');
  return {
    bindingId: value.bindingId,
    mediaDocumentId: value.mediaDocumentId,
    bytes: Number(value.bytes),
    digest: String(value.digest),
    url: mediaUrl(value.url, { bindingId: value.bindingId, origin, preview }),
    ...(value.urlExpiresAt === undefined ? {} : { urlExpiresAt: value.urlExpiresAt }),
    mimeType: String(value.mimeType),
    alt: String(value.alt),
    width: dimension(value.width),
    height: dimension(value.height),
  };
}

export function materializeContentMedia(
  value: unknown,
  media: Record<string, unknown>,
  {
    preview = false,
    path = '',
    format = 'asset',
  }: { preview?: boolean; path?: string; format?: 'asset' | 'url' } = {},
): unknown {
  if (Object.hasOwn(media, path)) {
    const asset = parseContentMedia(media[path], preview);
    if (format === 'url') return asset.url;
    if (!isRecord(value) || value.type !== 'media')
      return { ...asset, decorative: asset.alt === '' };
  }
  if (Array.isArray(value))
    return value.map((child, index) =>
      materializeContentMedia(child, media, {
        preview,
        format,
        path: mediaRowPath(path, child, index),
      }),
    );
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      materializeContentMedia(child, media, {
        preview,
        format,
        path: path ? `${path}.${key}` : key,
      }),
    ]),
  );
}

export function richTextMediaBindings(media: unknown, preview = false) {
  if (!isRecord(media)) throw new ContentReadError('invalid-response');
  const bindings = new Map<string, ReturnType<typeof parseContentMedia>>();
  for (const value of Object.values(media)) {
    const asset = parseContentMedia(value, preview);
    if (asset.mediaDocumentId) bindings.set(asset.mediaDocumentId, asset);
  }
  return bindings;
}

function dimension(value: unknown) {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0)
    throw new ContentReadError('invalid-response');
  return value;
}

export function richTextRelationBindings(value: unknown) {
  if (!isRecord(value)) throw new ContentReadError('invalid-response');
  const relations = new Map<string, { title: string; url: string }>();
  for (const [key, target] of Object.entries(value)) {
    if (
      !isRecord(target) ||
      !isContentId(target.id) ||
      (target.collection !== 'models' && target.collection !== 'articles') ||
      key !== `${target.collection}:${target.id}` ||
      typeof target.title !== 'string' ||
      !target.title.trim() ||
      typeof target.url !== 'string'
    )
      throw new ContentReadError('invalid-response');
    relations.set(key, { title: target.title, url: target.url });
  }
  return relations;
}

export function isContentMediaType(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^(?:image\/(?:png|jpeg|webp|avif|gif)|video\/(?:mp4|webm)|audio\/(?:mpeg|wav|ogg|mp4)|application\/pdf)$/.test(
      value,
    )
  );
}
function validMetadata(value: Record<string, unknown>) {
  return (
    isContentMediaType(value.mimeType) &&
    typeof value.alt === 'string' &&
    typeof value.bytes === 'number' &&
    Number.isSafeInteger(value.bytes) &&
    value.bytes >= 0 &&
    typeof value.digest === 'string' &&
    /^[a-f0-9]{64}$/.test(value.digest)
  );
}

function mediaRowPath(path: string, value: unknown, index: number) {
  const identity =
    isRecord(value) && typeof value.id === 'string' && !Object.hasOwn(value, 'collection')
      ? value.id
      : String(index);
  return path ? `${path}.${identity}` : identity;
}
