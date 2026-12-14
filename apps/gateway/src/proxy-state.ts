import {
  type Pricing,
  type ReservationQuote,
  quoteReservation,
  type ReservationMeasurement,
  type ReservationOutputBound,
} from "@gateway/kernel";
import { hostedToolDimensions, type Operation, type Usage } from "@gateway/ai/values";
import {
  fastUuid,
  type ApiKeyRecord,
  type ChannelRecord,
  type ConfigSnapshot,
  type PriceVersionRecord,
  type RouteRecord,
  type UpstreamAccountRecord,
} from "@gateway/ledger";
import { apiKeyVerifierForLookup } from "@gateway/runtime";
import { AdaptiveRoutingStats } from "./adaptive-routing-stats.ts";

export { fastUuid };

export class LruMap<K, V> {
  private readonly map = new Map<K, V>();

  constructor(private readonly maxEntries: number) {}

  get size(): number {
    return this.map.size;
  }

  get(key: K): V | undefined {
    const val = this.map.get(key);
    if (val === undefined) return undefined;
    if (this.map.size > 1) {
      this.map.delete(key);
      this.map.set(key, val);
    }
    return val;
  }

  set(key: K, value: V): void {
    if (this.maxEntries <= 0) return;
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(key, value);
  }

  clear(): void {
    this.map.clear();
  }
}

type CoarseDeadline = {
  deadlineMs: number;
  fired: boolean;
  cancelled: boolean;
  onExpire: () => void;
};

export class DeadlineWheel {
  private readonly coarse = new Set<CoarseDeadline>();
  private readonly exact = new Set<ReturnType<typeof setTimeout>>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  private ensureTimer(): void {
    if (this.timer || this.closed) return;
    this.timer = setInterval(() => {
      if (this.coarse.size === 0) return;
      const now = performance.now();
      for (const entry of this.coarse) {
        if (entry.cancelled || entry.fired) {
          this.coarse.delete(entry);
          continue;
        }
        if (now >= entry.deadlineMs) {
          entry.fired = true;
          this.coarse.delete(entry);
          entry.onExpire();
        }
      }
    }, 100);
    this.timer.unref();
  }

  schedule(timeoutMs: number, onExpire: () => void): () => void {
    if (this.closed) return () => {};
    if (timeoutMs < 1000) {
      let done = false;
      const handle = setTimeout(() => {
        if (done) return;
        done = true;
        this.exact.delete(handle);
        onExpire();
      }, timeoutMs);
      handle.unref();
      this.exact.add(handle);
      return () => {
        if (done) return;
        done = true;
        this.exact.delete(handle);
        clearTimeout(handle);
      };
    }
    return this.scheduleCoarse(timeoutMs, onExpire);
  }

  scheduleCoarse(timeoutMs: number, onExpire: () => void): () => void {
    if (this.closed) return () => {};
    const entry: CoarseDeadline = {
      deadlineMs: performance.now() + timeoutMs,
      fired: false,
      cancelled: false,
      onExpire,
    };
    this.coarse.add(entry);
    this.ensureTimer();
    return () => {
      if (entry.cancelled) return;
      entry.cancelled = true;
      this.coarse.delete(entry);
    };
  }

  close(): void {
    this.closed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.coarse.clear();
    for (const handle of this.exact) clearTimeout(handle);
    this.exact.clear();
  }
}

export type HydratedCandidate = {
  id: string;
  channel_id: string;
  account_id: string;
  priority: number;
  weight: number;
  operations: readonly Operation[];
  enabled: boolean;
  channel_enabled: boolean;
  account_active: boolean;
  same_protocol: boolean;
  route: RouteRecord;
  channel: ChannelRecord;
  account: UpstreamAccountRecord;
  billingPrice: PriceVersionRecord;
  costPrice: PriceVersionRecord;
};

export class ProxyRuntimeState {
  readonly deadlines = new DeadlineWheel();
  readonly adaptiveRouting = new AdaptiveRoutingStats();
  private readonly providerRates = new LruMap<
    string,
    { tokensPerSecond: number; expiresAt: number }
  >(4096);
  private readonly verifiedKeyCache: LruMap<string, ApiKeyRecord>;
  private readonly quoteCache: LruMap<string, ReservationQuote>;
  private readonly stickyRoutes = new LruMap<
    string,
    { channelId: string; expiresAt: number; faultMigrated?: boolean }
  >(10_000);
  private authCacheEpoch = -1;
  private authCachePepper = "";
  private quoteCacheEpoch = -1;
  private readonly localBillingAccountInFlight = new Map<string, number>();
  private readonly hydratedBySnapshot = new WeakMap<
    ConfigSnapshot,
    Map<string, HydratedCandidate[]>
  >();
  private readonly pricingWrappers = new WeakMap<PriceVersionRecord, Pricing>();
  private expiresBucket = -1;
  private readonly expiresByTtl = new Map<number, string>();

  constructor(cacheSize = 4096) {
    this.verifiedKeyCache = new LruMap<string, ApiKeyRecord>(cacheSize);
    this.quoteCache = new LruMap<string, ReservationQuote>(cacheSize);
  }

  lookupVerifiedKey(
    rawKey: string,
    snap: ConfigSnapshot,
    keyPepper: string,
  ): ApiKeyRecord | undefined {
    if (this.authCacheEpoch !== snap.epoch || this.authCachePepper !== keyPepper) {
      this.authCacheEpoch = snap.epoch;
      this.authCachePepper = keyPepper;
      this.verifiedKeyCache.clear();
    }
    const hit = this.verifiedKeyCache.get(rawKey);
    if (hit !== undefined) return hit;
    const digest = apiKeyVerifierForLookup(rawKey, keyPepper);
    const key = snap.keysByVerifier.get(digest);
    if (key) {
      this.verifiedKeyCache.set(rawKey, key);
    }
    return key;
  }

  quoteForPrice(
    snapEpoch: number,
    price: PriceVersionRecord,
    measurement: ReservationMeasurement,
    outputBound: ReservationOutputBound,
    cacheKey?: string,
  ): ReservationQuote {
    if (this.quoteCacheEpoch !== snapEpoch) {
      this.quoteCacheEpoch = snapEpoch;
      this.quoteCache.clear();
    }
    const ck =
      price.basis === "PROVIDER_USAGE" && measurement.images === undefined
        ? `${cacheKey ?? price.id}:${outputBound}:${measurement.tokenizerBoundApplied ? "t" : ""}${measurement.estimatedInputTokens ?? ""}:${measurement.visibleInputTokens ?? ""}:${
            measurement.authorizedHostedTools === undefined
              ? "*"
              : hostedToolDimensions
                  .filter((dimension) => measurement.authorizedHostedTools?.has(dimension))
                  .join(",")
          }:${hostedToolDimensions.map((dimension) => measurement.maxToolCalls?.[dimension] ?? "").join(",")}:${measurement.maxTotalToolCalls ?? ""}`
        : null;
    if (ck !== null) {
      const hit = this.quoteCache.get(ck);
      if (hit !== undefined) return hit;
    }
    const quote = quoteReservation(
      [
        {
          provider_id: price.id,
          id: price.id,
          currency: price.currency,
          rates: price.rates,
          ceilings: price.ceilings as Usage,
          basis: price.basis,
        },
      ],
      price.currency,
      measurement,
      outputBound,
    );
    const { prices: _prices, input_characters: _characters, ...reservation } = quote;
    if (ck !== null) this.quoteCache.set(ck, reservation);
    return reservation;
  }

  tryEnterBillingAccount(billingAccountId: string, concurrency: number): (() => void) | null {
    const cur = this.localBillingAccountInFlight.get(billingAccountId) ?? 0;
    if (cur >= concurrency) return null;
    this.localBillingAccountInFlight.set(billingAccountId, cur + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = (this.localBillingAccountInFlight.get(billingAccountId) ?? 1) - 1;
      if (next <= 0) this.localBillingAccountInFlight.delete(billingAccountId);
      else this.localBillingAccountInFlight.set(billingAccountId, next);
    };
  }

  billingAccountInFlight(billingAccountId: string): number {
    return this.localBillingAccountInFlight.get(billingAccountId) ?? 0;
  }

  getHydratedCandidates(
    snap: ConfigSnapshot,
    modelName: string,
    operation: Operation,
    isStream: boolean,
    build: () => HydratedCandidate[],
  ): HydratedCandidate[] {
    let byKey = this.hydratedBySnapshot.get(snap);
    if (!byKey) {
      byKey = new Map();
      this.hydratedBySnapshot.set(snap, byKey);
    }
    const key = `${modelName}\0${operation}\0${isStream ? 1 : 0}`;
    let list = byKey.get(key);
    if (!list) {
      list = build();
      byKey.set(key, list);
    }
    return list;
  }

  pricingOf(version: PriceVersionRecord): Pricing {
    let cached = this.pricingWrappers.get(version);
    if (!cached) {
      cached = { currency: version.currency, rates: version.rates };
      this.pricingWrappers.set(version, cached);
    }
    return cached;
  }

  cachedExpiresAt(ttlMs: number): string {
    const bucket = Math.floor(Date.now() / 100);
    if (bucket !== this.expiresBucket) {
      this.expiresBucket = bucket;
      this.expiresByTtl.clear();
    }
    let iso = this.expiresByTtl.get(ttlMs);
    if (!iso) {
      iso = new Date((bucket + 1) * 100 + ttlMs).toISOString();
      this.expiresByTtl.set(ttlMs, iso);
    }
    return iso;
  }

  getStickyChannel(key: string, now = Date.now()): string | undefined {
    const hit = this.stickyRoutes.get(key);
    if (!hit || hit.expiresAt <= now) return undefined;
    return hit.channelId;
  }

  getStickyEntry(
    key: string,
    now = Date.now(),
  ): { channelId: string; expiresAt: number; faultMigrated: boolean } | undefined {
    const hit = this.stickyRoutes.get(key);
    if (!hit || hit.expiresAt <= now) return undefined;
    return {
      channelId: hit.channelId,
      expiresAt: hit.expiresAt,
      faultMigrated: hit.faultMigrated === true,
    };
  }

  setStickyChannel(
    key: string,
    channelId: string,
    ttlMs = 15 * 60_000,
    now = Date.now(),
    faultMigrated = false,
  ): void {
    this.stickyRoutes.set(key, { channelId, expiresAt: now + ttlMs, faultMigrated });
  }

  providerThroughput(
    model: string,
    operation: Operation,
    channelId: string,
    now = performance.now(),
  ) {
    const measured = this.providerRates.get(`${operation}:${channelId}:${model}`);
    return measured && measured.expiresAt > now ? measured.tokensPerSecond : undefined;
  }

  recordProviderThroughput(
    model: string,
    operation: Operation,
    channelId: string,
    outputTokens: number,
    elapsedMs: number,
    now = performance.now(),
  ): void {
    if (
      !Number.isSafeInteger(outputTokens) ||
      outputTokens <= 0 ||
      !Number.isFinite(elapsedMs) ||
      elapsedMs <= 0
    )
      return;
    const previous = this.providerThroughput(model, operation, channelId, now);
    const rate = (outputTokens * 1000) / elapsedMs;
    this.providerRates.set(`${operation}:${channelId}:${model}`, {
      tokensPerSecond: previous === undefined ? rate : previous * 0.8 + rate * 0.2,
      expiresAt: now + 300_000,
    });
  }

  close(): void {
    this.deadlines.close();
    this.adaptiveRouting.close();
    this.verifiedKeyCache.clear();
    this.quoteCache.clear();
    this.stickyRoutes.clear();
    this.providerRates.clear();
    this.localBillingAccountInFlight.clear();
  }
}
