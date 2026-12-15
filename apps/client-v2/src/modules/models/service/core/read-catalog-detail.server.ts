import 'server-only';
import {
  createPublicReadCache,
  parseResponseCacheDirective,
  readPublicCachePolicy,
} from '../../../../lib/cache/public-read-cache.server';
import { gatewayURL } from '../../../../lib/gateway-url';
import { catalogIdentifier } from './catalog-projection.server';
import {
  consoleModelToCatalogDetail,
  readConsoleModelAliases,
} from './console-model-mapper.server';
import { PublicQuoteError } from './public-quote-error.server';
import { readQuoteResponse } from './quote-response.server';
import {
  modelCatalogSharedDeadlineMs,
  readPendingModelCatalog,
} from './pending-model-catalog.server';
import { DEFAULT_LOCALE } from '../../../../i18n/locale-registry';
import { isRecord } from '../../../../lib/validation';
import { readOfficialTokenPrice } from './catalog-official-pricing.server';
import type { ModelCatalogDetail } from '../../model-catalog-contract';

const catalogDetailCache = createPublicReadCache<ModelCatalogDetail | null>({
  name: 'catalog-detail',
  maxEntries: 512,
});

export function readCatalogDetail(
  origin: string,
  modelId: string,
  access: { signal: AbortSignal; deadline: number; locale?: string },
) {
  catalogIdentifier(modelId);
  const url = gatewayURL(origin, `/api/v1/models/${encodeURIComponent(modelId)}`);
  const locale = access.locale ?? DEFAULT_LOCALE;
  const key = JSON.stringify([origin, modelId, locale]);
  const policy = readPublicCachePolicy('catalog');
  const read = (limits: { signal: AbortSignal; deadline: number }) =>
    readPendingModelCatalog(key, limits, (signal) =>
      requestDetail(url, signal, { modelId, locale }),
    );
  if (policy.freshMs === 0) return read(access).then(({ detail }) => detail);
  return catalogDetailCache.read(key, {
    policy,
    signal: access.signal,
    loadTimeoutMs: modelCatalogSharedDeadlineMs,
    load: async ({ signal }) => {
      const { detail, ...directive } = await read({
        signal,
        deadline: Date.now() + modelCatalogSharedDeadlineMs,
      });
      return { status: 'fresh', value: detail, ...directive };
    },
  });
}

async function requestDetail(
  url: URL,
  signal: AbortSignal,
  { modelId, locale }: { modelId: string; locale: string },
) {
  let response: Response | undefined;
  try {
    response = await fetch(url, {
      headers: { Accept: 'application/json', 'Accept-Language': locale },
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'manual',
      signal,
    });
    signal.throwIfAborted();
    if (response.status === 404) {
      return {
        detail: unlistedOfficialPrice(modelId),
        ...parseResponseCacheDirective(response.headers),
      };
    }
    if (!response.ok) throw new PublicQuoteError('invalid-response');
    const directive = parseResponseCacheDirective(response.headers);
    const payload = await readQuoteResponse(response, signal);
    signal.throwIfAborted();
    const detail = consoleModelToCatalogDetail(payload);
    if (!detail || !readConsoleModelAliases(payload).includes(modelId)) {
      throw new PublicQuoteError('invalid-response');
    }
    return { detail: { ...detail, modelName: modelId }, ...directive };
  } finally {
    if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {});
  }
}

function unlistedOfficialPrice(modelName: string): ModelCatalogDetail | null {
  const raw = process.env.ONEASTER_UNLISTED_OFFICIAL_TOKEN_PRICES;
  if (!raw) return null;
  let values: unknown;
  try {
    values = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(values) || !Object.hasOwn(values, modelName)) return null;
  const officialTokenPrice = readOfficialTokenPrice(values[modelName]);
  if (!officialTokenPrice) return null;
  return {
    modelName,
    kind: 'text',
    available: false,
    rows: [],
    priceGroups: [],
    summaries: [],
    directoryPrice: null,
    pricingStatus: 'unavailable',
    textQuote: null,
    officialTokenPrice,
  };
}
