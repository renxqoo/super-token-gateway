import { lookup } from "node:dns/promises";
import { UpstreamPreDispatchError, type CancelRegistrar } from "@gateway/contracts";

export type DnsAddress = { address: string; family: number };
export type DnsLookupFn = (hostname: string) => Promise<DnsAddress[]>;
export type ResolveDns = (
  hostname: string,
  signal?: AbortSignal | null,
  onCancelRegister?: CancelRegistrar,
  dispatchDeadline?: number,
) => Promise<DnsAddress[]>;

export type DnsResolverOptions = {
  dnsCacheTtlMs?: number;
  dnsCacheMaxEntries?: number;
  dnsLookup?: DnsLookupFn;
};

type CachedDnsEntry = {
  addresses: DnsAddress[];
  expiresAt: number;
};

export function awaitDnsWithCancel(
  pending: Promise<DnsAddress[]>,
  signal?: AbortSignal | null,
  onCancelRegister?: CancelRegistrar,
  dispatchDeadline?: number,
): Promise<DnsAddress[]> {
  if (!signal && !onCancelRegister && dispatchDeadline === undefined) {
    return pending.catch(() => {
      throw new UpstreamPreDispatchError("upstream_dns", "Upstream address lookup failed");
    });
  }
  return new Promise<DnsAddress[]>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let detachCancel: (() => void) | undefined;
    const cleanup = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (signal) signal.removeEventListener("abort", abort);
      if (detachCancel) {
        const detach = detachCancel;
        detachCancel = undefined;
        detach();
      }
    };
    const abort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(
        new UpstreamPreDispatchError(
          "upstream_not_dispatched",
          "Upstream request cancelled before dispatch",
        ),
      );
    };
    if (signal) signal.addEventListener("abort", abort, { once: true });
    if (onCancelRegister) detachCancel = onCancelRegister(abort);
    if (settled) return;
    if (signal?.aborted) {
      abort();
      return;
    }
    if (dispatchDeadline !== undefined) {
      const remaining = dispatchDeadline - performance.now();
      if (!(remaining > 0)) {
        abort();
        return;
      }
      timer = setTimeout(abort, remaining);
    }
    pending.then(
      (addresses) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(addresses);
      },
      () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new UpstreamPreDispatchError("upstream_dns", "Upstream address lookup failed"));
      },
    );
  });
}

export function defaultDnsResolve(
  hostname: string,
  signal?: AbortSignal | null,
  onCancelRegister?: CancelRegistrar,
  dispatchDeadline?: number,
): Promise<DnsAddress[]> {
  return awaitDnsWithCancel(
    lookup(hostname, { all: true }) as Promise<DnsAddress[]>,
    signal,
    onCancelRegister,
    dispatchDeadline,
  );
}

export function createDnsResolver(options: DnsResolverOptions = {}) {
  const ttlMs = options.dnsCacheTtlMs ?? 5_000;
  const maxEntries = options.dnsCacheMaxEntries ?? 1024;
  const lookupFn: DnsLookupFn =
    options.dnsLookup ??
    ((hostname: string) => lookup(hostname, { all: true }) as Promise<DnsAddress[]>);
  const cache = new Map<string, CachedDnsEntry>();
  const inFlight = new Map<string, Promise<DnsAddress[]>>();

  return {
    peekCached(hostname: string): DnsAddress[] | undefined {
      if (ttlMs <= 0) return undefined;
      const hit = cache.get(hostname);
      if (!hit) return undefined;
      if (hit.expiresAt > performance.now()) return hit.addresses;
      cache.delete(hostname);
      return undefined;
    },
    resolve(
      hostname: string,
      signal?: AbortSignal | null,
      onCancelRegister?: CancelRegistrar,
      dispatchDeadline?: number,
    ): Promise<DnsAddress[]> {
      if (ttlMs > 0) {
        const now = performance.now();
        const hit = cache.get(hostname);
        if (hit) {
          if (hit.expiresAt > now) {
            if (cache.size >= maxEntries / 2) {
              cache.delete(hostname);
              cache.set(hostname, hit);
            }
            return Promise.resolve(hit.addresses);
          }
          cache.delete(hostname);
        }
      }
      let pending = inFlight.get(hostname);
      if (!pending) {
        pending = lookupFn(hostname)
          .then((addresses) => {
            if (ttlMs > 0 && addresses.length > 0) {
              if (cache.size >= maxEntries) {
                const oldest = cache.keys().next().value;
                if (oldest !== undefined) cache.delete(oldest);
              }
              cache.set(hostname, { addresses, expiresAt: performance.now() + ttlMs });
            }
            return addresses;
          })
          .finally(() => {
            inFlight.delete(hostname);
          });
        inFlight.set(hostname, pending);
      }
      return awaitDnsWithCancel(pending, signal, onCancelRegister, dispatchDeadline);
    },
    clear() {
      cache.clear();
    },
  };
}
