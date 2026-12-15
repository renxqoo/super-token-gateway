import { readModelPreviewResponse } from '../read-model-preview-response.server';
import { beforeEach, afterEach, vi } from 'vitest';
import {
  TransformStream as ServerTransformStream,
  WritableStream as ServerWritableStream,
} from 'node:stream/web';

export const request = { slug: 'published-model', locale: 'sv-SE' };
export const access = {
  origin: 'https://cms.oneaster.test',
  grant: 'scoped-preview-grant-'.padEnd(64, 'g'),
};
export const maximumBytes = 2 * 1024 * 1024;

export function configurePreviewFixtures() {
  beforeEach(() => {
    vi.stubEnv('ONEASTER_CONTENT_ORIGIN', access.origin);
    vi.stubGlobal('AbortController', serverAbortController);
    vi.stubGlobal('AbortSignal', serverAbortController().signal.constructor);
    vi.stubGlobal('TransformStream', ServerTransformStream);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });
}

export function response(body: BodyInit | null = '{}', init: ResponseInit = {}) {
  const headers = new Headers(init.headers);
  if (!headers.has('X-Preview-Expires-At'))
    headers.set('X-Preview-Expires-At', new Date(Date.now() + 600000).toISOString());
  if (!headers.has('content-type')) headers.set('content-type', 'application/json');
  return new Response(body, { ...init, headers });
}

export function fetchResponse(value: Response) {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(value);
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}

function serverAbortController() {
  let signal: AbortSignal | undefined;
  const writer = new ServerWritableStream({
    start({ signal: activeSignal }) {
      signal = activeSignal;
    },
  }).getWriter();
  if (!signal) throw new Error('A server stream must expose its native abort signal');
  return {
    signal,
    abort(reason?: unknown) {
      void writer.abort(reason).catch(() => {});
    },
  };
}

export async function flushCleanup() {
  for (let index = 0; index < 10; index++) await Promise.resolve();
}

export function targetUrl(value: Parameters<typeof fetch>[0]) {
  return new URL(value instanceof Request ? value.url : value).href;
}

export async function readPreviewValue(input: { slug: string; locale: string }, grant: string) {
  return (await readModelPreviewResponse(input, grant)).value;
}
