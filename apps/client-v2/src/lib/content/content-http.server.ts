import { createDeadline, runAbortable } from '../async';
import 'server-only';
import { unstable_rethrow } from 'next/navigation';
import { hasControlCharacters } from '../validation';
import {
  createPublicReadCache,
  parseResponseCacheDirective,
  readPublicCachePolicy,
  type PublicCacheLoadOutcome,
} from '../cache/public-read-cache.server';
import { ContentReadError } from './content-error';
import { readContentOrigin } from './content-config.server';
import { readBoundedJson } from './read-bounded-content.server';
import { contentBudgets } from './content-policy';
import { fetchContentResponse } from './fetch-content-response.server';
import { isEncodedArticleSlug } from './article-slug';
import { DEFAULT_LOCALE } from '../../i18n/locale-registry';

interface ContentAccess {
  signal?: AbortSignal;
  grant?: string;
  method?: 'POST';
  locale?: string;
}

interface ContentPayload {
  value: unknown;
  etag: string | null;
  expiresAt: string | null;
}

const publicContentCache = createPublicReadCache<ContentPayload>({
  name: 'content-http',
  maxEntries: 512,
});

export async function readContentResponse(
  path: string,
  query: Record<string, string | number | boolean> = {},
  access: ContentAccess = {},
): Promise<ContentPayload> {
  const url = contentUrl(path, query, access.grant !== undefined);
  const headers = requestHeaders(path, access, query);
  const policy =
    access.grant === undefined && access.method !== 'POST'
      ? readPublicCachePolicy(path === '/v1/public/announcements' ? 'announcements' : 'content')
      : { freshMs: 0, staleMs: 0 };
  if (policy.freshMs === 0) return fetchContentPayload({ url, access, headers });
  const key = JSON.stringify([url.href, headers.get('accept-language') ?? '']);
  return publicContentCache.read(key, {
    policy,
    signal: access.signal,
    load: ({ etag, signal }) =>
      loadCacheableContent({ url, access: { ...access, signal }, headers, etag }),
  });
}

async function loadCacheableContent({
  url,
  access,
  headers,
  etag,
}: {
  url: URL;
  access: ContentAccess;
  headers: Headers;
  etag: string | null;
}): Promise<PublicCacheLoadOutcome<ContentPayload>> {
  const nextHeaders = new Headers(headers);
  if (etag) nextHeaders.set('If-None-Match', etag);
  const outcome = await fetchContentOutcome({ url, access, headers: nextHeaders, etag });
  if (outcome.status === 'not-modified') return outcome;
  const { payload, ...directive } = outcome;
  return {
    ...directive,
    status: 'fresh',
    value: payload,
    etag: payload.etag,
  };
}

async function fetchContentPayload({
  url,
  access,
  headers,
}: {
  url: URL;
  access: ContentAccess;
  headers: Headers;
}): Promise<ContentPayload> {
  const outcome = await fetchContentOutcome({ url, access, headers, etag: null });
  if (outcome.status === 'not-modified') throw new ContentReadError('invalid-response');
  return outcome.payload;
}

async function fetchContentOutcome({
  url,
  access,
  headers,
  etag,
}: {
  url: URL;
  access: ContentAccess;
  headers: Headers;
  etag: string | null;
}) {
  const lifetime = createDeadline(contentBudgets.jsonTimeoutMilliseconds, {
    signal: access.signal,
    reason: new ContentReadError('unavailable'),
  });
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      lifetime.signal.throwIfAborted();
      const controller = new AbortController();
      const signal = AbortSignal.any([lifetime.signal, controller.signal]);
      try {
        return await runAbortable(signal, () =>
          readContentAttempt({ url, access, headers, signal, etag }),
        );
      } catch (error) {
        unstable_rethrow(error);
        if (
          !retryContentRead(error, {
            cancelled: lifetime.signal.aborted,
            method: access.method,
            attempt,
          })
        )
          throw error;
      } finally {
        controller.abort();
      }
    }
    throw new ContentReadError('unavailable');
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ContentReadError) throw error;
    throw new ContentReadError('unavailable');
  } finally {
    lifetime.dispose();
  }
}

function retryContentRead(
  error: unknown,
  {
    cancelled,
    method,
    attempt,
  }: { cancelled: boolean; method: ContentAccess['method']; attempt: number },
) {
  return !(error instanceof ContentReadError || cancelled || method === 'POST' || attempt);
}

async function readContentAttempt({
  url,
  access,
  headers,
  signal,
  etag,
}: {
  url: URL;
  access: ContentAccess;
  headers: Headers;
  signal: AbortSignal;
  etag: string | null;
}) {
  let response: Response | undefined;
  try {
    response = await fetchContentResponse(url, requestOptions(access, { headers, signal }), signal);
    signal.throwIfAborted();
    if (etag && response.status === 304) {
      const directive = parseResponseCacheDirective(response.headers);
      return {
        status: 'not-modified' as const,
        etag: response.headers.get('ETag') ?? etag,
        ...directive,
      };
    }
    validateResponse(response);
    const directive = parseResponseCacheDirective(response.headers);
    const stream = response.body?.pipeThrough(new TransformStream(), { signal });
    const body = stream ? new Response(stream, { headers: response.headers }) : response;
    return {
      status: 'fresh' as const,
      ...directive,
      payload: {
        value: await readBoundedJson(body),
        etag: response.headers.get('ETag'),
        expiresAt: response.headers.get('X-Preview-Expires-At'),
      },
    };
  } finally {
    if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {});
  }
}

export function contentUrl(
  path: string,
  query: Record<string, string | number | boolean>,
  privateAccess = false,
) {
  const origin = readContentOrigin();
  const blogPrefix = privateAccess ? '/v1/preview/blog/' : '/v1/public/blog/';
  const valid = path.startsWith(blogPrefix)
    ? path.length <= blogPrefix.length + 128 * 9 &&
      isEncodedArticleSlug(path.slice(blogPrefix.length))
    : path.length <= 160 && validPath(path, privateAccess);
  if (!origin || !valid) throw new ContentReadError('configuration');
  const url = new URL(path, origin);
  for (const [key, value] of Object.entries(query)) {
    if (
      !/^[a-zA-Z][a-zA-Z0-9]*$/.test(key) ||
      String(value).length > 2048 ||
      ['grant', 'token', 'snapshot', 'draft'].includes(key)
    )
      throw new ContentReadError('configuration');
    url.searchParams.set(key, String(value));
  }
  return url;
}

function validPath(path: string, privateAccess: boolean) {
  if (privateAccess)
    return (
      path === '/v1/preview/home' ||
      path === '/v1/preview/revoke' ||
      /^\/v1\/preview\/models\/[a-z0-9]+(?:-[a-z0-9]+)*(?:\/integrations)?$/.test(path)
    );
  return (
    [
      '/v1/public/interface',
      '/v1/public/about',
      '/v1/public/home',
      '/v1/public/models',
      '/v1/public/blog',
      '/v1/public/announcements',
    ].includes(path) ||
    /^\/v1\/public\/agreements\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(path) ||
    /^\/v1\/public\/models\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(path) ||
    /^\/v1\/public\/models\/[a-z0-9]+(?:-[a-z0-9]+)*\/integrations$/.test(path)
  );
}

function requestHeaders(
  path: string,
  access: ContentAccess,
  query: Record<string, string | number | boolean>,
) {
  const locale =
    access.locale ?? (typeof query.locale === 'string' ? query.locale : DEFAULT_LOCALE);
  const headers = new Headers({ Accept: 'application/json', 'Accept-Language': locale });
  if (access.grant !== undefined) {
    if (
      !access.grant ||
      access.grant.length > 1024 ||
      /\s/.test(access.grant) ||
      hasControlCharacters(access.grant)
    )
      throw new ContentReadError('configuration');
    headers.set('Authorization', `Bearer ${access.grant}`);
  }
  if ((path === '/v1/preview/revoke') !== (access.method === 'POST'))
    throw new ContentReadError('configuration');
  return headers;
}

function validateResponse(response: Response) {
  if (response.status === 429)
    throw new ContentReadError('rejected', 429, response.headers.get('Retry-After') ?? undefined);
  if (response.status === 404) throw new ContentReadError('not-found');
  if (response.status >= 400 && response.status < 500) throw new ContentReadError('rejected');
  if (response.status >= 500) throw new ContentReadError('unavailable');
  if (
    response.status !== 200 ||
    !/^application\/(?:[a-z0-9.+-]*\+)?json(?:\s*;|$)/i.test(
      response.headers.get('content-type') ?? '',
    )
  )
    throw new ContentReadError('invalid-response');
}

function requestOptions(
  access: ContentAccess,
  { headers, signal }: { headers: Headers; signal: AbortSignal },
): RequestInit {
  return {
    method: access.method ?? 'GET',
    cache: 'no-store',
    redirect: 'manual',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    headers,
    signal,
  };
}
