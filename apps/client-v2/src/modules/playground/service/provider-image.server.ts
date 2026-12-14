import 'server-only';
import { acceptsMedia } from '../contract';
import { rejectRequest } from './errors.server';
import { readBytes } from './read-body.server';

export async function readProviderImage(raw: unknown, signal: AbortSignal, allowedHosts: unknown) {
  const url = providerImageURL(raw, allowedHosts);
  const response = await fetch(url, {
    signal,
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
  });
  if (
    !response.ok ||
    !acceptsMedia('image', response.headers.get('content-type')?.split(';')[0] ?? '')
  ) {
    void response.body?.cancel().catch(() => {});
    rejectRequest(502);
  }
  return readBytes(response, 24 * 1024 * 1024, signal);
}

export function providerImageURL(raw: unknown, allowedHosts: unknown) {
  if (typeof raw !== 'string' || raw.length > 2048 || !URL.canParse(raw)) rejectRequest(502);
  const url = new URL(raw);
  if (
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    !Array.isArray(allowedHosts) ||
    !allowedHosts.some((host) => typeof host === 'string' && host.toLowerCase() === url.hostname)
  )
    rejectRequest(502);
  return url;
}
