import { createDeadline, runAbortable } from '../../../../lib/async';
import { isRecord } from '../../../../lib/validation';
import 'server-only';
import { unstable_rethrow } from 'next/navigation';
import {
  createPublicReadCache,
  parseResponseCacheDirective,
  readPublicCachePolicy,
} from '../../../../lib/cache/public-read-cache.server';
import type { CoreModelPricing, PublicModelPricing } from '../../public-model-pricing-contract';
import { PublicQuoteError } from './parse-public-quotes.server';
import { readQuoteResponse } from './quote-response.server';
import { isCatalogModelId } from './catalog-projection.server';
import {
  consoleModelToCatalogDetail,
  readConsoleModelAliases,
} from './console-model-mapper.server';
import { gatewayURL, readGatewayBaseURL } from '../../../../lib/gateway-url';
import { readCatalogDetail } from './read-catalog-detail.server';
import { ModelCatalogCapacityError } from './pending-model-catalog.server';
import type { ModelCatalogDetail } from '../../model-catalog-contract';
import { DEFAULT_LOCALE } from '../../../../i18n/locale-registry';

interface CatalogPageSnapshot {
  total: number;
  models: CoreModelPricing[];
  duplicateIds: string[];
  partial: boolean;
}

const pricingCatalogPages = createPublicReadCache<CatalogPageSnapshot>({
  name: 'public-model-pricing-catalog-pages',
  maxEntries: 128,
});

const pricingDeadlineMs = 5000;
const catalogSelectionDeadlineMs = 2000;
const pricingSelectionWindow = 100;

export function getPublicModelPricing(
  modelIds: readonly string[],
  {
    signal,
    locale = DEFAULT_LOCALE,
    includePriceGroups = false,
  }: { signal?: AbortSignal; locale?: string; includePriceGroups?: boolean } = {},
) {
  return readPricingSelection(modelIds, {
    callerSignal: signal,
    locale,
    includePriceGroups,
    readSnapshot: readSelectionSnapshot,
  });
}

export function getPublicCatalogModelPricing(
  modelIds: readonly string[],
  callerSignal?: AbortSignal,
  locale = DEFAULT_LOCALE,
) {
  if (modelIds.length > pricingSelectionWindow)
    return Promise.resolve<PublicModelPricing>({ status: 'unavailable' });
  return readPricingSelection(modelIds, {
    callerSignal,
    locale,
    readSnapshot: readSelectionSnapshot,
  });
}

async function readPricingSelection(
  modelIds: readonly string[],
  {
    callerSignal,
    locale,
    includePriceGroups = false,
    readSnapshot,
  }: {
    callerSignal?: AbortSignal;
    locale: string;
    includePriceGroups?: boolean;
    readSnapshot?: typeof readSelectionSnapshot;
  },
): Promise<PublicModelPricing> {
  if (modelIds.length === 0) return { status: 'available', models: [] };
  const ids = [...new Set(modelIds)];
  const validIds = ids.filter(isCatalogModelId);
  if (validIds.length === 0) return { status: 'unavailable' };
  const requested = new Set(validIds);
  const confirmed = new Map<string, CoreModelPricing | null>();
  await readPricingWithinBudget(async (origin, signal, deadline) => {
    const snapshot = await readSnapshot?.(origin, signal, locale);
    signal.throwIfAborted();
    for (const quote of snapshot ?? []) {
      if (requested.has(quote.modelId)) confirmed.set(quote.modelId, quote);
    }
    await readSelectionDetails(validIds, confirmed, {
      origin,
      signal,
      deadline,
      locale,
      includePriceGroups,
    });
  }, callerSignal);

  if (callerSignal?.aborted || confirmed.size === 0) return { status: 'unavailable' };
  const models = ids.flatMap((id) => confirmed.get(id) ?? []);
  const unavailableModelIds = ids.filter((id) => !confirmed.has(id));
  return {
    status: 'available',
    models,
    ...(unavailableModelIds.length > 0 && { unavailableModelIds }),
  };
}

function readSelectionDetails(
  ids: readonly string[],
  confirmed: Map<string, CoreModelPricing | null>,
  {
    origin,
    signal,
    deadline,
    locale,
    includePriceGroups,
  }: {
    origin: string;
    signal: AbortSignal;
    deadline: number;
    locale: string;
    includePriceGroups: boolean;
  },
) {
  const pendingIds = ids.filter((id) => !confirmed.has(id));
  const readModel = ids.length > 1 ? readCatalogDetailWithCapacity : readCatalogDetail;
  let next = 0;
  return Promise.all(
    Array.from({ length: Math.min(pendingIds.length, pricingSelectionWindow) }, async () => {
      while (next < pendingIds.length) {
        signal.throwIfAborted();
        const id = pendingIds[next++];
        try {
          const detail = await readModel(origin, id, { signal, deadline, locale });
          signal.throwIfAborted();
          confirmed.set(id, detail ? modelPricing(detail, includePriceGroups) : null);
        } catch (error) {
          unstable_rethrow(error);
        }
      }
    }),
  );
}

async function readCatalogDetailWithCapacity(
  origin: string,
  id: string,
  access: Parameters<typeof readCatalogDetail>[2],
) {
  for (;;) {
    try {
      return await readCatalogDetail(origin, id, access);
    } catch (error) {
      if (!(error instanceof ModelCatalogCapacityError)) throw error;
      await runAbortable(access.signal, () => error.capacity);
    }
  }
}

async function readSelectionSnapshot(origin: string, signal: AbortSignal, locale: string) {
  const lifetime = createDeadline(catalogSelectionDeadlineMs, { signal });
  const confirmed = new Map<string, CoreModelPricing>();
  const duplicates = new Set<string>();
  try {
    await runAbortable(lifetime.signal, () =>
      readPricingCatalog(
        origin,
        { signal: lifetime.signal, locale },
        ({ models, duplicateIds }) => {
          lifetime.signal.throwIfAborted();
          for (const id of duplicateIds) {
            confirmed.delete(id);
            duplicates.add(id);
          }
          for (const quote of models) {
            if (confirmed.has(quote.modelId)) {
              confirmed.delete(quote.modelId);
              duplicates.add(quote.modelId);
            } else if (!duplicates.has(quote.modelId)) {
              confirmed.set(quote.modelId, quote);
            }
          }
        },
      ),
    );
  } catch (error) {
    unstable_rethrow(error);
  } finally {
    lifetime.cancel();
  }
  return [...confirmed.values()];
}

export async function getPublicPricingCatalog(
  locale = DEFAULT_LOCALE,
): Promise<PublicModelPricing> {
  const models = await readPricingWithinBudget((origin, signal) =>
    readPricingCatalog(origin, { signal, locale }),
  );
  return models ? { status: 'available', models } : { status: 'unavailable' };
}

async function readPricingCatalog(
  origin: string,
  access: { signal: AbortSignal; locale: string },
  onPage?: (page: Awaited<ReturnType<typeof readCatalogPage>>) => void,
) {
  const first = await readCatalogPage(origin, 1, access);
  onPage?.(first);
  return [...first.models];
}

async function readCatalogPage(
  origin: string,
  page: number,
  access: { signal: AbortSignal; locale: string },
) {
  const policy = readPublicCachePolicy('catalog');
  if (policy.freshMs === 0) return (await fetchCatalogPage(origin, page, access)).value;
  return pricingCatalogPages.read(JSON.stringify([origin, access.locale, page]), {
    policy,
    signal: access.signal,
    loadTimeoutMs: pricingDeadlineMs,
    load: ({ signal }) => fetchCatalogPage(origin, page, { ...access, signal }),
  });
}

async function fetchCatalogPage(
  origin: string,
  _page: number,
  { signal, locale }: { signal: AbortSignal; locale: string },
) {
  const url = gatewayURL(origin, '/api/v1/models');
  url.search = new URLSearchParams({ include_all_operations: 'true' }).toString();
  let response: Response | undefined;
  try {
    response = await fetch(url, {
      headers: { Accept: 'application/json', 'Accept-Language': locale },
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'manual',
      signal,
    });
    if (!response.ok) invalid();
    const directive = parseResponseCacheDirective(response.headers);
    const receivedAt = Date.now();
    const payload = await readQuoteResponse(response, signal);
    const items = isRecord(payload) && Array.isArray(payload.items) ? payload.items : [];
    const total =
      isRecord(payload) && typeof payload.total === 'number' ? payload.total : items.length;
    const models: CoreModelPricing[] = [];
    const emitted = new Set<string>();
    for (const entry of items) {
      const detail = consoleModelToCatalogDetail(entry);
      if (!detail) continue;
      for (const alias of readConsoleModelAliases(entry)) {
        if (emitted.has(alias)) continue;
        emitted.add(alias);
        models.push(modelPricing({ ...detail, modelName: alias }, true));
      }
    }
    const value = { total, models, duplicateIds: [] as string[], partial: false };
    return {
      status: 'fresh' as const,
      value,
      ...directive,
      cacheable: directive.cacheable !== false && !value.partial,
      maxAgeMs:
        directive.maxAgeMs == null
          ? null
          : Math.max(0, directive.maxAgeMs - (Date.now() - receivedAt)),
    };
  } finally {
    if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {});
  }
}

export function trialKinds(detail: ModelCatalogDetail) {
  const kinds: NonNullable<CoreModelPricing['trialKinds']>[number][] = [];
  if (!detail.available) return kinds;
  if (detail.kind === 'text' && detail.supportsChat) kinds.push('text');
  if (detail.audioCapabilities?.operations.length) kinds.push('audio');
  const visual = detail.mediaGeneration;
  if (
    visual &&
    visual.modelId === detail.modelName &&
    visual.kind === detail.kind &&
    (visual.text || visual.references > 0)
  )
    kinds.push(visual.kind);
  return kinds;
}
function modelPricing(detail: ModelCatalogDetail, includePriceGroups = false): CoreModelPricing {
  return {
    modelId: detail.modelName,
    modelName: detail.modelName,
    ...(detail.displayName === undefined ? {} : { displayName: detail.displayName }),
    available: detail.available,
    trialKinds: trialKinds(detail),
    ...(detail.supportsChat && { supportsChat: true }),
    rows: detail.rows,
    summaries: detail.summaries,
    directoryPrice: detail.directoryPrice,
    ...(includePriceGroups && { priceGroups: articlePriceGroups(detail) }),
    pricingStatus: detail.pricingStatus,
    ...(detail.officialTokenPrice && { officialTokenPrice: detail.officialTokenPrice }),
  };
}
function articlePriceGroups(detail: ModelCatalogDetail) {
  return detail.priceGroups.flatMap((group) => {
    const rates = group.rates.filter(
      ({ key, unit }) => key !== 'input_duration' || unit !== 'second',
    );
    return rates.length > 0 ? [{ ...group, rates }] : [];
  });
}

async function readPricingWithinBudget<T>(
  read: (origin: string, signal: AbortSignal, deadline: number) => Promise<T>,
  callerSignal?: AbortSignal,
): Promise<T | undefined> {
  const deadline = Date.now() + pricingDeadlineMs;
  const lifetime = createDeadline(pricingDeadlineMs, { signal: callerSignal });
  try {
    const origin = readGatewayBaseURL(
      process.env.CONSOLE_API_ORIGIN ?? process.env.ONEASTER_API_ORIGIN,
    );
    if (!origin) invalid();
    return await runAbortable(lifetime.signal, () => read(origin, lifetime.signal, deadline));
  } catch (error) {
    unstable_rethrow(error);
    return undefined;
  } finally {
    lifetime.cancel();
  }
}

function invalid(): never {
  throw new PublicQuoteError('invalid-response');
}
