import 'server-only';
import { isRecord } from '../../../lib/validation';
import { maxMediaBytes } from '../contract';
import { readProviderImage } from './provider-image.server';
import { rejectRequest } from './errors.server';

export interface MediaItem {
  type: 'image' | 'audio' | 'video';
  mime_type: string;
  data: string;
}
export function binaryItem(kind: MediaItem['type'], bytes: Uint8Array, type: string): MediaItem {
  return { type: kind, mime_type: type, data: Buffer.from(bytes).toString('base64') };
}
export function imageType(bytes: Uint8Array) {
  if (
    bytes.length >= 8 &&
    [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)
  )
    return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)
    return 'image/jpeg';
  if (
    bytes.length >= 12 &&
    new TextDecoder().decode(bytes.slice(0, 4)) === 'RIFF' &&
    new TextDecoder().decode(bytes.slice(8, 12)) === 'WEBP'
  )
    return 'image/webp';
  return rejectRequest(502);
}
export function decodeBase64(value: unknown, maximum = maxMediaBytes) {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > Math.ceil(maximum / 3) * 4 ||
    value.length % 4 !== 0
  )
    rejectRequest(502);
  const decoded = Buffer.from(value, 'base64');
  if (decoded.length === 0 || decoded.length > maximum || decoded.toString('base64') !== value)
    rejectRequest(502);
  return Uint8Array.from(decoded);
}
export async function imageItems(value: unknown, signal: AbortSignal, resultHosts: unknown) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 32) rejectRequest(502);
  let total = 0;
  const items: MediaItem[] = [];
  for (const raw of value) {
    if (!isRecord(raw)) rejectRequest(502);
    signal.throwIfAborted();
    const bytes =
      typeof raw.b64_json === 'string' && raw.b64_json
        ? decodeBase64(raw.b64_json, 24 * 1024 * 1024)
        : await readProviderImage(raw.url, signal, resultHosts);
    total += bytes.length;
    if (total > maxMediaBytes) rejectRequest(502);
    items.push(binaryItem('image', bytes, imageType(bytes)));
  }
  return items;
}
export function mediaItemsResponse(items: MediaItem[], headers: Headers) {
  if (items.length === 1)
    return binaryMediaResponse(
      { bytes: decodeBase64(items[0].data), type: items[0].mime_type },
      headers,
    );
  return Response.json({ items }, { headers });
}
export function binaryMediaResponse(
  { bytes, type }: { bytes: Uint8Array<ArrayBuffer>; type: string },
  headers: Headers,
) {
  headers.set('Content-Type', type);
  headers.set('Content-Length', String(bytes.length));
  return new Response(bytes, { headers });
}
