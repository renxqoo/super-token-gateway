import 'server-only';
import { createDeadline, runAbortable } from '../async';

export type PublicCacheKind = 'content' | 'announcements' | 'export' | 'catalog';

export interface PublicCachePolicy {
  freshMs: number;
  staleMs: number;
}

interface CacheDirective {
  cacheable?: boolean;
  maxAgeMs?: number | null;
  mustRevalidate?: boolean;
}

export type PublicCacheLoadOutcome<T> = CacheDirective &
  (
    | { status: 'fresh'; value: T; etag?: string | null }
    | { status: 'not-modified'; etag?: string | null }
  );

export interface PublicCacheReadOptions<T> {
  policy: PublicCachePolicy;
  signal?: AbortSignal;
  loadTimeoutMs?: number;
  load: (context: {
    etag: string | null;
    signal: AbortSignal;
  }) => Promise<PublicCacheLoadOutcome<T>>;
}

interface CacheEntry<T> {
  value: T;
  etag: string | null;
  freshUntil: number;
  staleUntil: number;
  directive: CacheDirective;
}

interface PendingLoad<T> {
  controller: AbortController;
  subscribers: number;
  background: boolean;
  promise: Promise<T>;
}

interface CacheState<T> {
  store: Map<string, CacheEntry<T>>;
  pending: Map<string, PendingLoad<T>>;
  maxEntries: number;
  now: () => number;
}

const productionPolicies: Record<PublicCacheKind, PublicCachePolicy> = {
  content: { freshMs: 30_000, staleMs: 300_000 },
  announcements: { freshMs: 15_000, staleMs: 60_000 },
  export: { freshMs: 60_000, staleMs: 300_000 },
  catalog: { freshMs: 30_000, staleMs: 300_000 },
};

const developmentPolicy: PublicCachePolicy = { freshMs: 5_000, staleMs: 30_000 };
const disabledPolicy: PublicCachePolicy = { freshMs: 0, staleMs: 0 };

export function readPublicCachePolicy(kind: PublicCacheKind): PublicCachePolicy {
  const override = readConfiguredTtlMs(process.env.ONEASTER_PUBLIC_CACHE_MS);
  if (override !== null)
    return override === 0 ? disabledPolicy : { freshMs: override, staleMs: override * 10 };
  if (process.env.VITEST || process.env.ONEASTER_E2E_CONTENT === '1') return disabledPolicy;
  if (process.env.NODE_ENV === 'development') return developmentPolicy;
  return productionPolicies[kind];
}

function readConfiguredTtlMs(raw: string | undefined) {
  if (raw === undefined || !/^\d{1,7}$/.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed <= 3_600_000 ? parsed : null;
}

export function parseResponseCacheDirective(headers: Headers): CacheDirective {
  const header = headers.get('cache-control');
  if (!header) return {};
  const directives = new Map(
    header
      .toLowerCase()
      .split(',')
      .map((part) => {
        const [name, value] = part.trim().split('=', 2);
        return [name.trim(), value?.trim()] as const;
      }),
  );
  const sharedAge = readDirectiveSeconds(directives.get('s-maxage'));
  const seconds = sharedAge ?? readDirectiveSeconds(directives.get('max-age'));
  const age = readDirectiveSeconds(headers.get('age') ?? undefined) ?? 0;
  const freshMs = seconds === null ? null : Math.max(0, seconds - age) * 1000;
  return {
    cacheable: !directives.has('no-store') && !directives.has('private'),
    maxAgeMs: directives.has('no-cache') ? 0 : freshMs,
    mustRevalidate:
      sharedAge !== null || directives.has('must-revalidate') || directives.has('proxy-revalidate'),
  };
}

function readDirectiveSeconds(value: string | undefined) {
  const match = value?.match(/^(?:"(\d{1,10})"|(\d{1,10}))$/);
  return match ? Number(match[1] ?? match[2]) : null;
}

const sharedRegistrySlot = Symbol.for('oneaster.publicReadCache.v1');
const defaultClock = () => Date.now();

function isSharedRegistry(value: unknown): value is Map<string, unknown> {
  return value instanceof Map;
}

function readSharedRegistry(): Map<string, unknown> {
  const existing: unknown = Reflect.get(globalThis, sharedRegistrySlot);
  if (isSharedRegistry(existing)) return existing;
  const created = new Map<string, unknown>();
  Reflect.set(globalThis, sharedRegistrySlot, created);
  return created;
}

function isCacheState<T>(value: unknown): value is CacheState<T> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'store' in value &&
    'pending' in value &&
    value.store instanceof Map &&
    value.pending instanceof Map
  );
}

function resolveCacheState<T>({
  name,
  maxEntries,
  now,
}: {
  name?: string;
  maxEntries: number;
  now: () => number;
}): CacheState<T> {
  if (!name || process.env.VITEST || now !== defaultClock) {
    return {
      store: new Map<string, CacheEntry<T>>(),
      pending: new Map<string, PendingLoad<T>>(),
      maxEntries,
      now,
    };
  }
  const registry = readSharedRegistry();
  const existing = registry.get(name);
  if (isCacheState<T>(existing)) {
    existing.maxEntries = Math.max(existing.maxEntries, maxEntries);
    return existing;
  }
  const created: CacheState<T> = {
    store: new Map<string, CacheEntry<T>>(),
    pending: new Map<string, PendingLoad<T>>(),
    maxEntries,
    now,
  };
  registry.set(name, created);
  return created;
}

export function createPublicReadCache<T>({
  name,
  maxEntries = 512,
  now = defaultClock,
}: {
  name?: string;
  maxEntries?: number;
  now?: () => number;
} = {}) {
  const state = resolveCacheState<T>({ name, maxEntries, now });
  return {
    read: (key: string, options: PublicCacheReadOptions<T>) => readCache(state, key, options),
    clear: () => {
      state.store.clear();
      for (const entry of state.pending.values()) entry.controller.abort();
      state.pending.clear();
    },
    size: () => state.store.size,
  };
}

function touchEntry<T>(state: CacheState<T>, key: string, entry: CacheEntry<T>) {
  state.store.delete(key);
  state.store.set(key, entry);
  while (state.store.size > state.maxEntries) {
    const oldest = state.store.keys().next().value;
    if (oldest === undefined) break;
    state.store.delete(oldest);
  }
}

function resolveOutcome<T>(outcome: PublicCacheLoadOutcome<T>, existing?: CacheEntry<T>) {
  if (outcome.status === 'not-modified') {
    if (!existing) throw new Error('Unexpected 304 without cached entry');
    return { value: existing.value, etag: outcome.etag ?? existing.etag };
  }
  return { value: outcome.value, etag: outcome.etag ?? null };
}

function resolveDirective<T>(outcome: PublicCacheLoadOutcome<T>, existing?: CacheEntry<T>) {
  const previous = outcome.status === 'not-modified' ? existing?.directive : undefined;
  return {
    cacheable: outcome.cacheable ?? previous?.cacheable ?? true,
    maxAgeMs: outcome.maxAgeMs === undefined ? (previous?.maxAgeMs ?? null) : outcome.maxAgeMs,
    mustRevalidate: outcome.mustRevalidate ?? previous?.mustRevalidate ?? false,
  };
}

function applyOutcome<T>(
  state: CacheState<T>,
  key: string,
  context: {
    outcome: PublicCacheLoadOutcome<T>;
    existing?: CacheEntry<T>;
    policy: PublicCachePolicy;
  },
): T {
  const timestamp = state.now();
  const { outcome, existing, policy } = context;
  const { value, etag } = resolveOutcome(outcome, existing);
  const directive = resolveDirective(outcome, existing);
  const freshMs = Math.min(policy.freshMs, directive.maxAgeMs ?? policy.freshMs);
  const staleMs = directive.mustRevalidate || directive.maxAgeMs === 0 ? 0 : policy.staleMs;
  if (directive.cacheable && policy.freshMs > 0 && (freshMs > 0 || etag !== null)) {
    touchEntry(state, key, {
      value,
      etag,
      freshUntil: timestamp + freshMs,
      staleUntil: timestamp + freshMs + staleMs,
      directive,
    });
  } else {
    state.store.delete(key);
  }
  return value;
}

function startLoad<T>(
  state: CacheState<T>,
  key: string,
  context: {
    options: Pick<PublicCacheReadOptions<T>, 'policy' | 'load' | 'loadTimeoutMs'>;
    existing?: CacheEntry<T>;
    background: boolean;
  },
) {
  const active = state.pending.get(key);
  if (active && !active.controller.signal.aborted) return active;
  const controller = new AbortController();
  const record: PendingLoad<T> = {
    controller,
    subscribers: 0,
    background: context.background,
    promise: Promise.resolve()
      .then(async () => {
        const { load, loadTimeoutMs } = context.options;
        const deadline =
          loadTimeoutMs === undefined
            ? undefined
            : createDeadline(loadTimeoutMs, { signal: controller.signal });
        const signal = deadline?.signal ?? controller.signal;
        try {
          return await runAbortable(signal, () =>
            load({ etag: context.existing?.etag ?? null, signal }),
          );
        } finally {
          deadline?.cancel();
        }
      })
      .then((outcome) => {
        controller.signal.throwIfAborted();
        return applyOutcome(state, key, {
          outcome,
          existing: context.existing,
          policy: context.options.policy,
        });
      })
      .finally(() => {
        if (state.pending.get(key) === record) state.pending.delete(key);
      }),
  };
  state.pending.set(key, record);
  return record;
}

function subscribeLoad<T>(record: PendingLoad<T>, signal?: AbortSignal) {
  if (signal?.aborted) return Promise.reject(signal.reason);
  record.subscribers++;
  let released = false;
  function release() {
    if (released) return;
    released = true;
    record.subscribers--;
    if (record.subscribers === 0 && !record.background) record.controller.abort();
  }
  if (!signal) return record.promise.finally(release);
  return runAbortable(signal, () => record.promise).finally(release);
}

function readCache<T>(
  state: CacheState<T>,
  key: string,
  options: PublicCacheReadOptions<T>,
): Promise<T> {
  if (options.signal?.aborted) return Promise.reject(options.signal.reason);
  const existing = options.policy.freshMs > 0 ? state.store.get(key) : undefined;
  if (existing) {
    const timestamp = state.now();
    touchEntry(state, key, existing);
    if (timestamp < existing.freshUntil) return Promise.resolve(existing.value);
    if (timestamp < existing.staleUntil) {
      const refresh = startLoad(state, key, { options, existing, background: true });
      void refresh.promise.catch(() => {});
      return Promise.resolve(existing.value);
    }
  }
  const load = startLoad(state, key, { options, existing, background: false });
  return subscribeLoad(load, options.signal);
}
