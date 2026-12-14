import 'server-only';
import { providerImageURL } from './provider-image.server';
import { PlaygroundError } from './errors.server';

export async function readHistoryCDN(
  request: Request,
  delivery: { url: string; hosts: string[] },
  signal: AbortSignal,
) {
  const url = providerImageURL(delivery.url, delivery.hosts);
  const range = request.headers.get('Range');
  const response = await fetch(url, {
    method: request.method,
    headers: range ? { Range: range } : undefined,
    signal,
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
  });
  if (response.ok || response.status === 429 || (range && response.status === 416)) return response;
  void response.body?.cancel().catch(() => {});
  const expired = response.status === 404 || response.status === 410;
  throw new PlaygroundError(
    expired ? 410 : 503,
    expired ? 'generation_asset_expired' : 'generation_artifacts_unavailable',
  );
}
