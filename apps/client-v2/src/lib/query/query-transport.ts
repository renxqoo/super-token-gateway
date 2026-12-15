import { isRecord } from '../validation';
import { QueryReadError, parseQueryFailure, unwrapQueryResult } from './query-error';
import { runQueryRead, type QueryReadOptions } from './query-read';
import { pageLanguageHeaders } from '../page-language';

export interface QueryTransportOptions<T> extends QueryReadOptions {
  parse: (data: unknown) => T;
  init?: Omit<RequestInit, 'signal' | 'cache' | 'credentials' | 'redirect'>;
  fetcher?: typeof fetch;
}

export function readQueryResult<T>(path: string, options: QueryTransportOptions<T>): Promise<T> {
  const init = { ...options.init, headers: pageLanguageHeaders(options.init?.headers) };
  return runQueryRead(async (signal) => {
    const response = await (options.fetcher ?? fetch)(path, {
      ...init,
      signal,
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
    });
    if (
      [502, 503, 504].includes(response.status) &&
      !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')
    ) {
      void response.body?.cancel().catch(() => {});
      throw new QueryReadError({ kind: 'network', httpStatus: response.status });
    }
    const body = await readJson(response, signal);
    if (response.status !== 200 && (!isRecord(body) || body.ok !== false))
      throw invalidHttpResponse(response);
    if (isRecord(body) && body.ok === false) {
      const failure = parseQueryFailure(body.error);
      if (!failure) throw invalidHttpResponse(response);
      const seconds = failure.retryAfterSeconds ?? retryAfter(response.headers.get('Retry-After'));
      throw new QueryReadError({
        ...failure,
        httpStatus: failure.httpStatus ?? response.status,
        ...(seconds === null ? {} : { retryAfterSeconds: seconds }),
      });
    }
    return unwrapQueryResult(body, options.parse);
  }, options);
}

function retryAfter(value: string | null) {
  if (value === null) return null;
  if (/^\d+$/.test(value)) return Number(value);
  const date = Date.parse(value);
  return Number.isFinite(date) && date >= Date.now() ? (date - Date.now()) / 1000 : null;
}

function invalidHttpResponse(response: Response) {
  const seconds = response.status === 429 ? retryAfter(response.headers.get('Retry-After')) : null;
  return new QueryReadError({
    kind: 'invalid-response',
    httpStatus: response.status,
    ...(seconds === null || !Number.isFinite(seconds) ? {} : { retryAfterSeconds: seconds }),
  });
}

async function readJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw invalidHttpResponse(response);
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  let text = '';
  let size = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  try {
    if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? ''))
      throw new Error('Invalid content type');
    for (;;) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 2097152) throw new Error('Invalid body size');
      text += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } catch {
    signal.throwIfAborted();
    throw invalidHttpResponse(response);
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}
