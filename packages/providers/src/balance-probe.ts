import { readBounded, UpstreamPreDispatchError } from "@gateway/contracts";
import { safeFetch } from "@gateway/runtime";
import { applyProbeAuth, joinProviderUrl, type ChannelProbeInput } from "./channel-probe.ts";
import { resolveChannelProvider } from "./resolve.ts";

const DEFAULT_BALANCE_TIMEOUT_MS = 10_000;
const MAX_BALANCE_BODY_BYTES = 1024 * 1024;
const utf8Decoder = new TextDecoder();

export type UpstreamBalanceItem = {
  readonly currency: string;
  readonly total: string;
  readonly granted?: string | undefined;
  readonly topped_up?: string | undefined;
};

export type UpstreamBalanceSnapshot = {
  readonly status: "ok" | "unsupported" | "error";
  readonly balances: readonly UpstreamBalanceItem[];
  readonly currency: string | null;
  readonly balance: string | null;
  readonly checked_at: string;
  readonly error_message?: string | null | undefined;
  readonly raw_detail?: Record<string, unknown> | undefined;
};

type BalanceAdapterFormat = "deepseek" | "openrouter" | "moonshot" | "siliconflow" | "oneapi";

type BalanceProbeDescriptor = {
  readonly path: string;
  readonly format: BalanceAdapterFormat;
  readonly originRelative: boolean;
  readonly defaultCurrency: string;
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined;
};

const BUILTIN_BALANCE_ADAPTERS: Readonly<Record<string, BalanceProbeDescriptor>> = {
  deepseek: {
    path: "/user/balance",
    format: "deepseek",
    originRelative: false,
    defaultCurrency: "CNY",
  },
  openrouter: {
    path: "/api/v1/credits",
    format: "openrouter",
    originRelative: false,
    defaultCurrency: "USD",
  },
  moonshot: {
    path: "/v1/users/me/balance",
    format: "moonshot",
    originRelative: false,
    defaultCurrency: "CNY",
  },
  siliconflow: {
    path: "/v1/user/info",
    format: "siliconflow",
    originRelative: false,
    defaultCurrency: "CNY",
  },
};

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asAmountString(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return trimmed;
  }
  return null;
}

function normalizeCurrency(value: unknown, fallback: string): string {
  if (typeof value === "string") {
    const upper = value.trim().toUpperCase();
    if (/^[A-Z]{3,8}$/.test(upper)) return upper;
  }
  return fallback;
}

function resolveBalanceDescriptor(
  presetKey: string,
  routingPolicy?: Record<string, unknown>,
): BalanceProbeDescriptor | null {
  const custom = asRecord(routingPolicy?.balance_probe);
  if (custom) {
    const rawPath = typeof custom.path === "string" ? custom.path.trim() : "";
    const path = rawPath.startsWith("/") ? rawPath : "/api/user/self";
    const rawFormat = typeof custom.format === "string" ? custom.format.trim().toLowerCase() : "";
    const format: BalanceAdapterFormat =
      rawFormat === "deepseek" ||
      rawFormat === "openrouter" ||
      rawFormat === "moonshot" ||
      rawFormat === "siliconflow" ||
      rawFormat === "oneapi"
        ? rawFormat
        : "oneapi";
    const defaultCurrency = normalizeCurrency(custom.currency, "USD");
    const extraHeaders: Record<string, string> = {};
    if (typeof custom.user_id === "string" && custom.user_id.trim()) {
      extraHeaders["New-Api-User"] = custom.user_id.trim();
    }
    return {
      path,
      format,
      originRelative: custom.origin_relative === true,
      defaultCurrency,
      ...(Object.keys(extraHeaders).length > 0 ? { extraHeaders } : {}),
    };
  }
  return BUILTIN_BALANCE_ADAPTERS[presetKey.trim().toLowerCase()] ?? null;
}

function parseBalancePayload(
  format: BalanceAdapterFormat,
  payload: unknown,
  defaultCurrency: string,
): UpstreamBalanceItem[] | null {
  const root = asRecord(payload);
  if (!root) return null;

  if (format === "deepseek") {
    const infos = Array.isArray(root.balance_infos) ? root.balance_infos : null;
    if (!infos) return null;
    const out: UpstreamBalanceItem[] = [];
    for (const item of infos) {
      const rec = asRecord(item);
      if (!rec) continue;
      const total = asAmountString(rec.total_balance);
      if (total === null) continue;
      const granted = asAmountString(rec.granted_balance);
      const toppedUp = asAmountString(rec.topped_up_balance);
      out.push({
        currency: normalizeCurrency(rec.currency, defaultCurrency),
        total,
        ...(granted !== null ? { granted } : {}),
        ...(toppedUp !== null ? { topped_up: toppedUp } : {}),
      });
    }
    return out;
  }

  if (format === "openrouter") {
    const data = asRecord(root.data) ?? root;
    const totalCredits = Number(data.total_credits);
    const totalUsage = Number(data.total_usage ?? 0);
    if (!Number.isFinite(totalCredits) || !Number.isFinite(totalUsage)) return null;
    const remaining = Math.max(0, totalCredits - totalUsage);
    return [
      {
        currency: defaultCurrency,
        total: remaining.toFixed(6).replace(/\.?0+$/, "") || "0",
        topped_up: String(totalCredits),
      },
    ];
  }

  if (format === "moonshot") {
    const data = asRecord(root.data) ?? root;
    const avail = asAmountString(data.available_balance);
    if (avail === null) return null;
    const voucher = asAmountString(data.voucher_balance);
    const cash = asAmountString(data.cash_balance);
    return [
      {
        currency: defaultCurrency,
        total: avail,
        ...(voucher !== null ? { granted: voucher } : {}),
        ...(cash !== null ? { topped_up: cash } : {}),
      },
    ];
  }

  if (format === "siliconflow") {
    const data = asRecord(root.data) ?? root;
    const total = asAmountString(data.totalBalance ?? data.balance);
    if (total === null) return null;
    const granted = asAmountString(data.balance);
    const chargeBalance = asAmountString(data.chargeBalance);
    return [
      {
        currency: defaultCurrency,
        total,
        ...(granted !== null ? { granted } : {}),
        ...(chargeBalance !== null ? { topped_up: chargeBalance } : {}),
      },
    ];
  }

  const data = asRecord(root.data) ?? root;
  const directBalance = asAmountString(data.balance ?? data.available_balance);
  if (directBalance !== null) {
    return [{ currency: normalizeCurrency(data.currency, defaultCurrency), total: directBalance }];
  }
  const quota = Number(data.quota);
  if (Number.isFinite(quota)) {
    const divisor = Number(data.quota_per_unit ?? 500_000);
    const safeDivisor = Number.isFinite(divisor) && divisor > 0 ? divisor : 500_000;
    const usd = quota / safeDivisor;
    return [
      {
        currency: normalizeCurrency(data.currency, defaultCurrency),
        total: usd.toFixed(6).replace(/\.?0+$/, "") || "0",
      },
    ];
  }
  return null;
}

export async function fetchProviderBalance(
  input: ChannelProbeInput,
): Promise<UpstreamBalanceSnapshot> {
  const checkedAt = new Date().toISOString();
  const resolved = resolveChannelProvider(input.providerPreset, {
    base_url: input.baseUrl,
    routing_policy: input.routingPolicy,
  });
  if (!resolved) {
    return {
      status: "unsupported",
      balances: [],
      currency: null,
      balance: null,
      checked_at: checkedAt,
    };
  }

  const descriptor = resolveBalanceDescriptor(resolved.preset.key, input.routingPolicy);
  if (!descriptor) {
    return {
      status: "unsupported",
      balances: [],
      currency: null,
      balance: null,
      checked_at: checkedAt,
    };
  }

  const url = joinProviderUrl(resolved.baseUrl, descriptor.path, descriptor.originRelative);
  const headers: Record<string, string> = {
    accept: "application/json",
    ...resolved.provider.config.extra_headers,
    ...descriptor.extraHeaders,
  };
  if (!applyProbeAuth(url, headers, resolved.provider.config.auth, input.secret)) {
    return {
      status: "unsupported",
      balances: [],
      currency: null,
      balance: null,
      checked_at: checkedAt,
    };
  }

  const timeoutMs = input.timeoutMs ?? DEFAULT_BALANCE_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("balance_probe_timeout")), timeoutMs);
  timer.unref?.();
  const send = input.fetchImpl;

  try {
    const response = await safeFetch(
      url,
      {
        method: "GET",
        headers,
        signal: controller.signal,
      },
      input.allowPrivateUpstream ?? false,
      input.privateUpstreamCidrs ?? [],
      send ? (u, init) => send(u, init) : fetch,
    );
    const bytes = await readBounded(response.body, MAX_BALANCE_BODY_BYTES, controller.signal).catch(
      () => new Uint8Array(0),
    );
    const text = bytes.byteLength > 0 ? utf8Decoder.decode(bytes) : "";
    let parsed: unknown;
    try {
      parsed = text.trim() ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }

    if (response.status < 200 || response.status >= 300) {
      return {
        status: "error",
        balances: [],
        currency: null,
        balance: null,
        checked_at: checkedAt,
        error_message: `Upstream balance probe returned HTTP ${response.status}`,
      };
    }

    const balances = parseBalancePayload(descriptor.format, parsed, descriptor.defaultCurrency);
    if (!balances) {
      return {
        status: "error",
        balances: [],
        currency: null,
        balance: null,
        checked_at: checkedAt,
        error_message: "Unable to parse upstream balance response",
      };
    }

    const primary = balances[0];
    return {
      status: "ok",
      balances,
      currency: primary?.currency ?? null,
      balance: primary?.total ?? null,
      checked_at: checkedAt,
      ...(asRecord(parsed) ? { raw_detail: asRecord(parsed)! } : {}),
    };
  } catch (error) {
    if (error instanceof UpstreamPreDispatchError && error.code === "unsafe_upstream") {
      throw error;
    }
    return {
      status: "error",
      balances: [],
      currency: null,
      balance: null,
      checked_at: checkedAt,
      error_message: (error instanceof Error ? error.message : String(error)).slice(0, 500),
    };
  } finally {
    clearTimeout(timer);
  }
}
