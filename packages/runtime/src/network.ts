import {
  UpstreamPreDispatchError,
  type CancelRegistrar,
  type FastUpstreamResult,
} from "@gateway/contracts";
import { isValidHttpHeaderName, isValidHttpHeaderValue } from "./bun-http1-codec.ts";
import { DEFAULT_DIAL_QUEUE_WAIT_MS, type DialLimits } from "./dial-scheduler.ts";
import {
  createDnsResolver,
  defaultDnsResolve,
  type DnsAddress,
  type DnsLookupFn,
} from "./dns-resolver.ts";
import { createHttpPool, type PinnedRequestInit } from "./http-pool.ts";
import { isForbiddenPrivateHostname } from "./ip.ts";
import {
  isPermittedUpstreamAddress,
  pinAddress,
  pinnedRequest,
  readUrlMeta,
  resolveUpstreamOrigin,
  runWithTransientTlsRetry,
  useAddresses,
  type DispatchInit,
  type FetchInit,
  type UpstreamOrigin,
} from "./upstream-origin.ts";

export { isValidHttpHeaderName, isValidHttpHeaderValue };

export type TransportOptions = {
  dnsCacheTtlMs?: number;
  dnsCacheMaxEntries?: number;
  dnsLookup?: DnsLookupFn;
  dial?: DialLimits;
  maxQueued?: number;
  maxQueueBytes?: number;
  maxIdle?: number;
  dialConcurrency?: number;
  dialRatePerSec?: number;
  dialMaxQueued?: number;
};

export type PreparedDispatch = {
  fetchFast(init: FetchInit): Promise<FastUpstreamResult>;
  release(): void;
};

function createPreparedDispatch(
  outbound: { release(): void },
  send: (request: FetchInit) => Promise<FastUpstreamResult>,
): PreparedDispatch {
  let available = true;
  return {
    async fetchFast(request) {
      if (!available)
        throw new UpstreamPreDispatchError("upstream_not_dispatched", "Dispatch unavailable");
      available = false;
      try {
        if (request.body instanceof ReadableStream) {
          throw new TypeError("Prepared dispatch requires a buffered request body");
        }
        return await send(request);
      } finally {
        outbound.release();
      }
    },
    release() {
      available = false;
      outbound.release();
    },
  };
}

export function createTransport(maxConnections = 1024, options: TransportOptions = {}) {
  const pool = createHttpPool(maxConnections, options);
  const dns = createDnsResolver(options);
  const fallbackBudget = options.dial?.maxQueueWaitMs ?? DEFAULT_DIAL_QUEUE_WAIT_MS;
  return {
    tryPrepareDispatchSync(
      url: URL,
      allowPrivate: boolean,
      privateCidrs: readonly string[] = [],
    ): PreparedDispatch | null {
      const meta = readUrlMeta(url);
      if (meta.unsafe) return null;
      if (!allowPrivate && !meta.ipFamily && isForbiddenPrivateHostname(meta.hostname)) return null;
      const addresses = meta.literalAddresses ?? dns.peekCached(meta.hostname);
      if (!addresses || addresses.length !== 1) return null;
      const entry = addresses[0]!;
      if (!entry.family || entry.address.includes("%")) return null;
      if (!isPermittedUpstreamAddress(meta.protocol, entry.address, allowPrivate, privateCidrs)) {
        return null;
      }
      const secure = meta.protocol === "https:";
      const outbound = pool.tryReserveSync(entry.address, meta.port, meta.tls, secure);
      if (!outbound) return null;
      const origin: UpstreamOrigin = {
        url: meta.url,
        host: meta.host,
        addresses,
        tls: meta.tls,
        ipLiteral: Boolean(meta.ipFamily),
      };
      let pinnedUrl: URL;
      if (meta.ipFamily) {
        pinnedUrl = meta.url;
      } else {
        const host = entry.family === 6 ? `[${entry.address}]` : entry.address;
        if (host === meta.rawHostname) {
          pinnedUrl = meta.url;
        } else {
          let cachedPinned = meta.pinnedUrls.get(host);
          if (!cachedPinned) {
            cachedPinned = new URL(meta.url);
            cachedPinned.hostname = host;
            if (meta.pinnedUrls.size >= 8) meta.pinnedUrls.clear();
            meta.pinnedUrls.set(host, cachedPinned);
          }
          pinnedUrl = cachedPinned;
        }
      }
      return createPreparedDispatch(outbound, (request) => {
        const sendInit = pinnedRequest(origin, request);
        if (!origin.tls) {
          sendInit.outbound = outbound;
          return pool.sendFast(pinnedUrl, sendInit);
        }
        return runWithTransientTlsRetry(
          sendInit,
          (attemptInit, retry) => {
            if (retry) {
              delete attemptInit.outbound;
              return pool.sendFast(pinnedUrl, attemptInit);
            }
            attemptInit.outbound = outbound;
            return pool.sendFast(pinnedUrl, attemptInit);
          },
          () => outbound.release(),
        );
      });
    },
    async prepareDispatch(
      url: URL,
      bytes: number,
      init: DispatchInit,
      allowPrivate: boolean,
      privateCidrs: readonly string[] = [],
    ): Promise<PreparedDispatch> {
      const cancel = init.onCancelRegister ? new AbortController() : null;
      const detach = cancel && init.onCancelRegister?.((reason) => cancel.abort(reason));
      const admission = cancel
        ? {
            ...(init.dispatchDeadline === undefined
              ? {}
              : { dispatchDeadline: init.dispatchDeadline }),
            signal: init.signal ? AbortSignal.any([init.signal, cancel.signal]) : cancel.signal,
            ...(init.onTiming ? { onTiming: init.onTiming } : {}),
          }
        : init;
      const { origin, outbound, selectedIndex } = await (async () => {
        try {
          const origin = await resolveUpstreamOrigin(
            url,
            admission,
            allowPrivate,
            privateCidrs,
            dns.resolve,
          );
          const { outbound, index } = await useAddresses(
            origin,
            admission,
            fallbackBudget,
            async (target, attempt, index) => ({
              outbound: await pool.reserve(target, origin.tls, bytes, attempt),
              index,
            }),
          );
          if (admission.signal?.aborted) {
            outbound.release();
            throw new UpstreamPreDispatchError(
              "upstream_not_dispatched",
              "Upstream dispatch cancelled",
            );
          }
          return { origin, outbound, selectedIndex: index };
        } finally {
          detach?.();
        }
      })();
      return createPreparedDispatch(outbound, (request) =>
        useAddresses(
          origin,
          pinnedRequest(origin, request),
          fallbackBudget,
          async (pinned, init, index, retry) => {
            if (retry || index !== selectedIndex) return pool.sendFast(pinned, init);
            try {
              return await pool.sendFast(pinned, { ...init, outbound });
            } finally {
              outbound.release();
            }
          },
          selectedIndex,
        ),
      );
    },
    async fetch(
      url: URL,
      init: FetchInit,
      allowPrivate: boolean,
      privateCidrs: readonly string[] = [],
    ) {
      const origin = await resolveUpstreamOrigin(
        url,
        init,
        allowPrivate,
        privateCidrs,
        dns.resolve,
      );
      return useAddresses(origin, pinnedRequest(origin, init), fallbackBudget, pool.send);
    },
    async fetchFast(
      url: URL,
      init: FetchInit,
      allowPrivate: boolean,
      privateCidrs: readonly string[] = [],
    ): Promise<FastUpstreamResult> {
      const origin = await resolveUpstreamOrigin(
        url,
        init,
        allowPrivate,
        privateCidrs,
        dns.resolve,
      );
      return useAddresses(origin, pinnedRequest(origin, init), fallbackBudget, pool.sendFast);
    },
    sseFraming: pool.sseFraming,
    bufferedBody: pool.bufferedBody,
    close() {
      dns.clear();
      pool.close();
    },
  };
}

export async function safeFetch(
  url: URL,
  init: RequestInit &
    Pick<PinnedRequestInit, "dispatchDeadline" | "headersValidated" | "onCancelRegister">,
  allowPrivate: boolean,
  privateCidrs: readonly string[] = [],
  send: (url: URL, init: PinnedRequestInit) => Promise<Response> = fetch,
  resolveDns: (
    hostname: string,
    signal?: AbortSignal | null,
    onCancelRegister?: CancelRegistrar,
    dispatchDeadline?: number,
  ) => Promise<DnsAddress[]> = defaultDnsResolve,
): Promise<Response> {
  const origin = await resolveUpstreamOrigin(url, init, allowPrivate, privateCidrs, resolveDns);
  const first = pinAddress(origin, origin.addresses[0]!);
  return send(first, pinnedRequest(origin, init));
}
