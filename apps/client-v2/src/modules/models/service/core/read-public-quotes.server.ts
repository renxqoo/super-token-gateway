import { createDeadline, runAbortable } from '../../../../lib/async';
import 'server-only';
import {
  createPublicReadCache,
  readPublicCachePolicy,
} from '../../../../lib/cache/public-read-cache.server';
import { gatewayURL, readGatewayBaseURL } from '../../../../lib/gateway-url';
import { isRecord } from '../../../../lib/validation';
import { unstable_rethrow } from 'next/navigation';
import type { CoreModelQuote, PublicModelQuotes } from '../../model-runtime-contract';
import { consoleModelToQuote } from './console-model-mapper.server';
import { PublicQuoteError } from './parse-public-quotes.server';
import { readQuoteResponse } from './quote-response.server';
import { DEFAULT_LOCALE } from '../../../../i18n/locale-registry';

const publicQuotesCache = createPublicReadCache<CoreModelQuote[]>({
  name: 'public-quotes',
  maxEntries: 32,
});

export async function getPublicModelQuotes(
  signal?: AbortSignal,
  locale = DEFAULT_LOCALE,
): Promise<PublicModelQuotes> {
  const lifetime = createDeadline(5000, { signal });
  try {
    const url = publicQuotesUrl(process.env.CONSOLE_API_ORIGIN ?? process.env.ONEASTER_API_ORIGIN);
    if (signal?.aborted) return { status: 'unavailable', reason: 'aborted' };
    const policy = readPublicCachePolicy('catalog');
    const quotes = await runAbortable(lifetime.signal, () =>
      policy.freshMs === 0
        ? requestQuotes(url, lifetime.signal, locale)
        : publicQuotesCache.read(JSON.stringify([url.origin, url.pathname, locale]), {
            policy,
            signal: lifetime.signal,
            loadTimeoutMs: 5000,
            load: async ({ signal: loadSignal }) => ({
              status: 'fresh',
              value: await requestQuotes(url, loadSignal, locale),
            }),
          }),
    );
    return { status: 'available', quotes };
  } catch (error) {
    unstable_rethrow(error);
    return {
      status: 'unavailable',
      reason: quoteFailure(error, signal),
    };
  } finally {
    lifetime.cancel();
  }
}

async function requestQuotes(url: URL, signal: AbortSignal, locale: string) {
  let response: Response | undefined;
  try {
    response = await fetch(url, {
      headers: { Accept: 'application/json', 'Accept-Language': locale },
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'manual',
      signal,
    });
    if (signal.aborted) throw new PublicQuoteError('aborted');
    if (!response.ok) throw new PublicQuoteError('unavailable');
    const payload = await readQuoteResponse(response, signal);
    if (!isRecord(payload) || !Array.isArray(payload.items)) {
      throw new PublicQuoteError('invalid-response');
    }
    const quotes: CoreModelQuote[] = [];
    for (const row of payload.items) {
      const quote = consoleModelToQuote(row);
      if (quote) quotes.push(quote);
    }
    return quotes;
  } finally {
    if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {});
  }
}

function publicQuotesUrl(raw: string | undefined) {
  const origin = readGatewayBaseURL(raw);
  if (!origin) throw new PublicQuoteError('configuration');
  const url = gatewayURL(origin, '/api/v1/models');
  url.search = new URLSearchParams({ include_all_operations: 'true' }).toString();
  return url;
}

function quoteFailure(error: unknown, signal?: AbortSignal) {
  if (signal?.aborted) return 'aborted';
  return error instanceof PublicQuoteError ? error.reason : 'unavailable';
}
