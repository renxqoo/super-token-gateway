import { createDeadline, runAbortable } from '../async';
import { fetchContentResponse } from './fetch-content-response.server';
import 'server-only';
import { unstable_rethrow } from 'next/navigation';
import {
  createPublicReadCache,
  parseResponseCacheDirective,
  readPublicCachePolicy,
} from '../cache/public-read-cache.server';
import { ContentReadError } from './content-error';
import { readContentOrigin } from './content-config.server';
import { contentBudgets } from './content-policy';
import { parseContentExport } from './parse-content-export.server';
import { DEFAULT_LOCALE } from '../../i18n/locale-registry';

const exportCache = createPublicReadCache<unknown[]>({
  name: 'content-export',
  maxEntries: 64,
});

export async function readContentExport(
  path: string,
  query: { kind?: 'model-guides'; locale?: string; bucket?: number },
): Promise<unknown[]> {
  const url = exportUrl(path, query);
  const policy = readPublicCachePolicy('export');
  if (policy.freshMs === 0) return fetchContentExport(url, query);
  const key = JSON.stringify([url.href, query.locale ?? DEFAULT_LOCALE]);
  return exportCache.read(key, {
    policy,
    load: async ({ signal }) => {
      const { items, ...directive } = await fetchContentExportOutcome(url, query, signal);
      return { status: 'fresh', value: items, ...directive };
    },
  });
}

async function fetchContentExport(
  url: URL,
  query: { kind?: 'model-guides'; locale?: string; bucket?: number },
) {
  return (await fetchContentExportOutcome(url, query)).items;
}

async function fetchContentExportOutcome(
  url: URL,
  query: { kind?: 'model-guides'; locale?: string; bucket?: number },
  callerSignal?: AbortSignal,
) {
  const lifetime = createDeadline(contentBudgets.exportTimeoutMilliseconds, {
    signal: callerSignal,
    reason: new ContentReadError('unavailable'),
  });
  const { signal } = lifetime;
  let response: Response | undefined;
  try {
    response = await runAbortable(signal, () =>
      fetchContentResponse(
        url,
        {
          method: 'GET',
          cache: 'no-store',
          redirect: 'manual',
          credentials: 'omit',
          headers: {
            Accept: 'application/x-ndjson',
            'Accept-Language': query.locale ?? DEFAULT_LOCALE,
          },
          signal,
        },
        signal,
      ),
    );
    signal.throwIfAborted();
    validateResponse(response);
    const directive = parseResponseCacheDirective(response.headers);
    const stream = response.body?.pipeThrough(new TransformStream(), { signal });
    const body = stream ? new Response(stream) : response;
    const items = await runAbortable(signal, () =>
      parseContentExport(body, {
        kind: query.kind ?? 'sitemap',
        ...(query.locale === undefined ? {} : { locale: query.locale }),
      }),
    );
    return { items, ...directive };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ContentReadError) throw error;
    throw new ContentReadError('unavailable');
  } finally {
    lifetime.cancel();
    if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {});
  }
}

function exportUrl(
  path: string,
  query: { kind?: 'model-guides'; locale?: string; bucket?: number },
) {
  const origin = readContentOrigin();
  if (!origin || (path !== '/v1/public/index' && path !== '/v1/public/sitemap'))
    throw new ContentReadError('configuration');
  validateExportQuery(path, query);
  if (query.locale !== undefined && Intl.getCanonicalLocales(query.locale)[0] !== query.locale)
    throw new ContentReadError('configuration');
  if (
    query.bucket !== undefined &&
    (!Number.isInteger(query.bucket) ||
      query.bucket < 0 ||
      query.bucket >= contentBudgets.sitemapShards)
  )
    throw new ContentReadError('configuration');
  const url = new URL(path, origin);
  for (const [key, value] of Object.entries(query))
    if (value !== undefined) url.searchParams.set(key, String(value));
  return url;
}

function validateResponse(response: Response) {
  if (response.status >= 500) throw new ContentReadError('unavailable');
  if (response.status >= 400) throw new ContentReadError('rejected', response.status);
  if (
    response.status !== 200 ||
    !/^application\/x-ndjson(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')
  )
    throw new ContentReadError('invalid-response');
}

function validateExportQuery(
  path: string,
  query: { kind?: 'model-guides'; locale?: string; bucket?: number },
) {
  if (
    (path === '/v1/public/index' && (!query.kind || !query.locale || query.bucket !== undefined)) ||
    (path === '/v1/public/sitemap' && (query.kind !== undefined || query.locale !== undefined))
  )
    throw new ContentReadError('configuration');
}
