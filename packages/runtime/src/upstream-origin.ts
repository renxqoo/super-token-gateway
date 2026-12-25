import { isIP } from "node:net";
import { UpstreamPreDispatchError, type CancelRegistrar } from "@gateway/contracts";
import { isValidHttpHeaderName, isValidHttpHeaderValue } from "./bun-http1-codec.ts";
import type { DnsAddress, ResolveDns } from "./dns-resolver.ts";
import type { PinnedRequestInit } from "./http-pool.ts";
import { inCidrs, isForbiddenPrivateHostname, isPublicAddress } from "./ip.ts";
import { markUpstream } from "./transport-timing.ts";

export type DispatchInit = Pick<
  PinnedRequestInit,
  "signal" | "dispatchDeadline" | "onCancelRegister" | "onTiming"
>;

export type FetchInit = RequestInit &
  Pick<
    PinnedRequestInit,
    "dispatchDeadline" | "headersValidated" | "onCancelRegister" | "onTiming"
  >;

export type UpstreamOrigin = {
  url: URL;
  host: string;
  addresses: DnsAddress[];
  tls: PinnedRequestInit["tls"];
  ipLiteral: boolean;
};

export type CachedUrlMeta = {
  href: string;
  url: URL;
  protocol: string;
  host: string;
  hostname: string;
  rawHostname: string;
  port: number;
  ipFamily: number;
  unsafe: boolean;
  tls: PinnedRequestInit["tls"];
  literalAddresses: DnsAddress[] | null;
  pinnedUrls: Map<string, URL>;
};

const IP_FAMILY_CACHE = new Map<string, number>();
const URL_META_CACHE = new WeakMap<URL, CachedUrlMeta>();

function cachedIpFamily(hostname: string): number {
  const hit = IP_FAMILY_CACHE.get(hostname);
  if (hit !== undefined) return hit;
  const fam = isIP(hostname);
  if (IP_FAMILY_CACHE.size >= 512) IP_FAMILY_CACHE.clear();
  IP_FAMILY_CACHE.set(hostname, fam);
  return fam;
}

export function readUrlMeta(input: URL): CachedUrlMeta {
  const cached = URL_META_CACHE.get(input);
  const href = input.href;
  if (cached && cached.href === href) return cached;
  const copy = new URL(href);
  const protocol = copy.protocol;
  const unsafe =
    Boolean(copy.username || copy.password) || (protocol !== "https:" && protocol !== "http:");
  const rawHost = copy.hostname;
  const hostname = rawHost.charCodeAt(0) === 91 ? rawHost.slice(1, -1) : rawHost;
  const ipFamily = cachedIpFamily(hostname);
  const port = copy.port ? Number(copy.port) : protocol === "https:" ? 443 : 80;
  const tls =
    protocol === "https:"
      ? { rejectUnauthorized: true as const, ...(!ipFamily && { serverName: hostname }) }
      : undefined;
  const meta: CachedUrlMeta = {
    href,
    url: copy,
    protocol,
    host: copy.host,
    hostname,
    rawHostname: rawHost,
    port,
    ipFamily,
    unsafe,
    tls,
    literalAddresses: ipFamily ? [{ address: hostname, family: ipFamily }] : null,
    pinnedUrls: new Map(),
  };
  URL_META_CACHE.set(input, meta);
  return meta;
}

export function isPermittedUpstreamAddress(
  protocol: string,
  address: string,
  allowPrivate: boolean,
  privateCidrs: readonly string[],
): boolean {
  if (allowPrivate) return true;
  const permittedPrivate = inCidrs(address, privateCidrs);
  if (protocol !== "https:" && !permittedPrivate) return false;
  return isPublicAddress(address) || permittedPrivate;
}

export async function resolveUpstreamOrigin(
  url: URL,
  init: DispatchInit,
  allowPrivate: boolean,
  privateCidrs: readonly string[],
  resolveDns: ResolveDns,
): Promise<UpstreamOrigin> {
  url = new URL(url);
  if (url.username || url.password || (url.protocol !== "https:" && url.protocol !== "http:"))
    throw new UpstreamPreDispatchError("unsafe_upstream", "Unsafe upstream URL");
  const signal = init.signal;
  const cancelled = () =>
    new UpstreamPreDispatchError(
      "upstream_not_dispatched",
      "Upstream request cancelled before dispatch",
    );
  const expired = () =>
    init.dispatchDeadline !== undefined && !(performance.now() < init.dispatchDeadline);
  if (signal?.aborted || expired()) throw cancelled();
  const rawHost = url.hostname;
  const hostname = rawHost.charCodeAt(0) === 91 ? rawHost.slice(1, -1) : rawHost;
  const ipFamily = cachedIpFamily(hostname);
  if (!allowPrivate && !ipFamily && isForbiddenPrivateHostname(hostname)) {
    throw new UpstreamPreDispatchError("unsafe_upstream", "Upstream address is not permitted");
  }
  let addresses: DnsAddress[];
  if (ipFamily) addresses = [{ address: hostname, family: ipFamily }];
  else {
    markUpstream(init.onTiming, "dns_start");
    try {
      addresses = await resolveDns(hostname, signal, init.onCancelRegister, init.dispatchDeadline);
    } finally {
      markUpstream(init.onTiming, "dns_end");
    }
  }
  if (signal?.aborted || expired()) throw cancelled();
  if (
    !addresses.length ||
    addresses.some(
      (entry) =>
        !entry.family || entry.address.includes("%") || isIP(entry.address) !== entry.family,
    )
  )
    throw new UpstreamPreDispatchError("upstream_dns", "Upstream address lookup failed");
  if (
    addresses.some(
      (entry) =>
        !isPermittedUpstreamAddress(url.protocol, entry.address, allowPrivate, privateCidrs),
    )
  ) {
    throw new UpstreamPreDispatchError("unsafe_upstream", "Upstream address is not permitted");
  }
  const tls =
    url.protocol === "https:"
      ? { rejectUnauthorized: true as const, ...(!ipFamily && { serverName: hostname }) }
      : undefined;
  const ordered =
    addresses.length === 1
      ? addresses
      : [
          ...new Map(
            addresses
              .filter((entry) => entry.family === 4)
              .concat(addresses.filter((entry) => entry.family === 6))
              .map((entry) => [entry.address, entry]),
          ).values(),
        ];
  return { url, host: url.host, addresses: ordered, tls, ipLiteral: Boolean(ipFamily) };
}

export function pinAddress(origin: UpstreamOrigin, address: DnsAddress): URL {
  const host = address.family === 6 ? `[${address.address}]` : address.address;
  if (host === origin.url.hostname) return origin.url;
  const pinned = new URL(origin.url);
  pinned.hostname = host;
  return pinned;
}

export function pinnedRequest(origin: UpstreamOrigin, init: FetchInit): PinnedRequestInit {
  const { host, tls, ipLiteral } = origin;
  let headers: HeadersInit;
  let headersValidated = false;
  if (init.headers instanceof Headers || Array.isArray(init.headers)) {
    const h = new Headers(init.headers);
    if (!ipLiteral || !h.has("host")) h.set("host", host);
    h.set("accept-encoding", "identity");
    headers = h;
  } else if (init.headersValidated && init.headers) {
    const plain = { ...(init.headers as Record<string, string>) };
    if (!ipLiteral || !("host" in plain)) plain.host = host;
    plain["accept-encoding"] = "identity";
    headers = plain;
    headersValidated = true;
  } else {
    const plain: Record<string, string> = {};
    if (init.headers) {
      for (const k in init.headers) {
        const v = init.headers[k];
        if (v === undefined) continue;
        if (!isValidHttpHeaderName(k) || !isValidHttpHeaderValue(v)) {
          throw new TypeError("Invalid HTTP header");
        }
        plain[k.toLowerCase()] = v;
      }
    }
    if (!ipLiteral || !("host" in plain)) plain.host = host;
    plain["accept-encoding"] = "identity";
    headers = plain;
    headersValidated = true;
  }
  const sendInit: PinnedRequestInit = {
    headers,
    headersValidated,
    redirect: "manual",
    proxy: false,
  };
  if (init.method !== undefined) sendInit.method = init.method;
  if (init.body !== undefined) sendInit.body = init.body;
  if (init.signal !== undefined) sendInit.signal = init.signal;
  if (init.dispatchDeadline !== undefined) sendInit.dispatchDeadline = init.dispatchDeadline;
  if (init.onCancelRegister !== undefined) sendInit.onCancelRegister = init.onCancelRegister;
  if (init.onTiming) sendInit.onTiming = init.onTiming;
  if (tls) sendInit.tls = tls;
  return sendInit;
}

function canTryAnotherAddress(error: unknown) {
  if (!(error instanceof UpstreamPreDispatchError)) return false;
  if (error.code === "upstream_connect" || error.code === "upstream_not_dispatched") return true;
  if (error.code !== "upstream_tls") return false;
  const cause = error.cause as { code?: string } | undefined;
  return (
    !cause ||
    /^(ECONNRESET|ECONNREFUSED|ECONNABORTED|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|EPIPE)$/.test(
      cause.code ?? "",
    )
  );
}

function canRetryTransientTlsHandshake(error: unknown, init: PinnedRequestInit): boolean {
  if (!(error instanceof UpstreamPreDispatchError) || error.code !== "upstream_tls") return false;
  if (init.body instanceof ReadableStream && init.dispatchDeadline === undefined) return false;
  const cause = error.cause as { code?: string } | undefined;
  return !cause || /^(ECONNRESET|ECONNABORTED|EPIPE)$/.test(cause.code ?? "");
}

export async function runWithTransientTlsRetry<T>(
  init: PinnedRequestInit,
  run: (attemptInit: PinnedRequestInit, retry: boolean) => Promise<T>,
  onBeforeRetry?: () => void,
): Promise<T> {
  let cancelled = false;
  const register = init.onCancelRegister;
  const attemptInit: PinnedRequestInit = register
    ? {
        ...init,
        onCancelRegister: (cancel) =>
          register((reason) => {
            cancelled = true;
            cancel(reason);
          }),
      }
    : init;
  try {
    return await run(attemptInit, false);
  } catch (error) {
    onBeforeRetry?.();
    if (
      cancelled ||
      init.signal?.aborted ||
      (init.dispatchDeadline !== undefined && performance.now() >= init.dispatchDeadline) ||
      !canRetryTransientTlsHandshake(error, init)
    ) {
      throw error;
    }
    return await run(attemptInit, true);
  }
}

export async function useAddresses<T>(
  origin: UpstreamOrigin,
  init: PinnedRequestInit,
  fallbackBudget: number,
  tryAddress: (url: URL, init: PinnedRequestInit, index: number, retry?: boolean) => Promise<T>,
  firstIndex = 0,
): Promise<T> {
  const { addresses } = origin;
  if (addresses.length - firstIndex === 1) {
    const pinned = pinAddress(origin, addresses[firstIndex]!);
    if (!origin.tls) return tryAddress(pinned, init, firstIndex, false);
    return runWithTransientTlsRetry(init, (attemptInit, retry) =>
      tryAddress(pinned, attemptInit, firstIndex, retry),
    );
  }

  const deadline = init.dispatchDeadline ?? performance.now() + fallbackBudget;
  const register = init.onCancelRegister;
  let cancelled = false;
  const onCancelRegister: CancelRegistrar | undefined = register
    ? (cancel) =>
        register((reason) => {
          cancelled = true;
          cancel(reason);
        })
    : undefined;
  for (let index = firstIndex; ; index++) {
    const now = performance.now();
    const remaining = addresses.length - index;
    const addressDeadline =
      remaining === 1
        ? deadline
        : Math.min(
            now + fallbackBudget,
            now + (deadline - now) / (index === firstIndex ? 2 : remaining),
          );
    try {
      return await tryAddress(
        pinAddress(origin, addresses[index]!),
        {
          ...init,
          dispatchDeadline: addressDeadline,
          ...(onCancelRegister ? { onCancelRegister } : {}),
        },
        index,
      );
    } catch (error) {
      if (
        remaining === 1 ||
        cancelled ||
        init.signal?.aborted ||
        performance.now() >= deadline ||
        !canTryAnotherAddress(error)
      )
        throw error;
    }
  }
}
