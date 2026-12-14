import 'server-only';
import { createDeadline, runAbortable } from '../../../../lib/async';
import type { ModelCatalogDetail } from '../../model-catalog-contract';
import type { parseResponseCacheDirective } from '../../../../lib/cache/public-read-cache.server';
import { PublicQuoteError } from './parse-public-quotes.server';

type Quote = { detail: ModelCatalogDetail | null } & ReturnType<typeof parseResponseCacheDirective>;
export const modelCatalogSharedDeadlineMs = 10_000;

export class ModelCatalogCapacityError extends PublicQuoteError {
  constructor(readonly capacity: Promise<void>) {
    super('unavailable');
  }
}

interface PendingQuote {
  key: string;
  state: 'queued' | 'active' | 'settled';
  consumers: Map<AbortSignal, number>;
  lifetime?: ReturnType<typeof createDeadline>;
  controller: AbortController;
  result: ReturnType<typeof Promise.withResolvers<Quote>>;
  read: (signal: AbortSignal) => Promise<Quote>;
}

const pending = new Map<string, PendingQuote>();
const queue = new Set<PendingQuote>();
let active = 0;
let scheduled = false;
let capacityWaiter: ReturnType<typeof Promise.withResolvers<void>> | undefined;

export function readPendingModelCatalog(
  key: string,
  { signal, deadline }: { signal: AbortSignal; deadline: number },
  read: (signal: AbortSignal) => Promise<Quote>,
): Promise<Quote> {
  if (signal.aborted) return Promise.reject(new PublicQuoteError('unavailable'));
  let entry = pending.get(key);
  if (!entry) {
    if (pending.size >= 128) {
      capacityWaiter ??= Promise.withResolvers<void>();
      return Promise.reject(new ModelCatalogCapacityError(capacityWaiter.promise));
    }
    entry = {
      key,
      state: 'queued',
      consumers: new Map(),
      controller: new AbortController(),
      result: Promise.withResolvers<Quote>(),
      read,
    };
    pending.set(key, entry);
    queue.add(entry);
  }
  const result = subscribe(entry, signal, deadline);
  schedule();
  return result;
}

function subscribe(entry: PendingQuote, signal: AbortSignal, deadline: number): Promise<Quote> {
  entry.consumers.set(signal, deadline);
  return new Promise((resolve, reject) => {
    let released = false;
    function release() {
      if (released) return;
      released = true;
      signal.removeEventListener('abort', cancel);
      entry.consumers.delete(signal);
      if (entry.consumers.size === 0 && entry.state !== 'settled')
        settle(entry, { error: new PublicQuoteError('unavailable') });
    }
    function cancel() {
      release();
      reject(new PublicQuoteError('unavailable'));
    }
    signal.addEventListener('abort', cancel, { once: true });
    entry.result.promise.then(
      (value) => {
        release();
        return resolve(value);
      },
      (error: unknown) => {
        release();
        return reject(error);
      },
    );
  });
}

function schedule() {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    for (const entry of queue) {
      if (active >= 20) break;
      if (
        ![...entry.consumers].some(([signal, deadline]) => !signal.aborted && deadline > Date.now())
      ) {
        settle(entry, { error: new PublicQuoteError('unavailable') });
        continue;
      }
      queue.delete(entry);
      entry.state = 'active';
      active++;
      const lifetime = createDeadline(modelCatalogSharedDeadlineMs, {
        signal: entry.controller.signal,
        reason: new PublicQuoteError('unavailable'),
      });
      entry.lifetime = lifetime;
      void runAbortable(lifetime.signal, () => entry.read(lifetime.signal)).then(
        (value) => settle(entry, { value }),
        (error: unknown) => settle(entry, { error }),
      );
    }
  });
}

function settle(entry: PendingQuote, result: { value: Quote } | { error: unknown }) {
  if (entry.state === 'settled') return;
  if (entry.state === 'active') active--;
  entry.state = 'settled';
  entry.lifetime?.cancel();
  pending.delete(entry.key);
  queue.delete(entry);
  const available = capacityWaiter;
  capacityWaiter = undefined;
  available?.resolve();
  entry.controller.abort();
  if ('error' in result) entry.result.reject(result.error);
  else entry.result.resolve(result.value);
  schedule();
}
