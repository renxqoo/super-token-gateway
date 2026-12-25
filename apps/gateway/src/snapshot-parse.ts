import { operations as ALL_OPERATIONS, type Operation } from "@gateway/ai/values";
import type { FallbackSubsidyPolicy } from "@gateway/db";
import { parseJsonField } from "@gateway/kernel";
import type { PlatformSettings } from "./snapshot-types.ts";

export { parseJsonField };

export type ParsedFallbackSubsidyPolicy = {
  readonly enabled: boolean;
  readonly maxSubsidyPerRequestAtoms: bigint;
  readonly maxSubsidyPerHourAtoms: bigint;
};

const VALID_OPERATIONS = new Set<string>(ALL_OPERATIONS);

export function parseBigIntSetting(raw: unknown, fallback: bigint, min = 0n): bigint {
  const val = typeof raw === "string" ? raw.trim() : raw;
  if (typeof val === "bigint") return val >= min ? val : fallback;
  if (typeof val === "number" && Number.isInteger(val)) {
    const out = BigInt(val);
    return out >= min ? out : fallback;
  }
  if (typeof val === "string" && /^-?\d+$/.test(val)) {
    const out = BigInt(val);
    return out >= min ? out : fallback;
  }
  return fallback;
}

export function parseOptionalBigIntSetting(raw: unknown, min = 0n): bigint | null {
  if (raw === null || raw === undefined) return null;
  const val = typeof raw === "string" ? raw.trim() : raw;
  if (typeof val === "bigint") return val >= min ? val : null;
  if (typeof val === "number" && Number.isSafeInteger(val)) {
    const out = BigInt(val);
    return out >= min ? out : null;
  }
  if (typeof val === "string" && /^-?\d+$/.test(val)) {
    const out = BigInt(val);
    return out >= min ? out : null;
  }
  return null;
}

export function parseOptionalBoundedIntSetting(
  raw: unknown,
  min: number,
  max: number,
): number | null {
  if (raw === null || raw === undefined) return null;
  let parsed: number | null = null;
  if (typeof raw === "number" && Number.isSafeInteger(raw)) {
    parsed = raw;
  } else if (typeof raw === "bigint") {
    const num = Number(raw);
    if (Number.isSafeInteger(num) && BigInt(num) === raw) parsed = num;
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^-?\d+$/.test(trimmed)) {
      const num = Number(trimmed);
      if (Number.isSafeInteger(num)) parsed = num;
    }
  }
  if (parsed === null || parsed < min || parsed > max) return null;
  return parsed;
}

export function parseOperations(raw: string[] | null | undefined): Operation[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: Operation[] = [];
  for (const entry of raw) {
    if (typeof entry === "string" && VALID_OPERATIONS.has(entry)) {
      out.push(entry as Operation);
    }
  }
  return out;
}

function parseNonNegativeAtomsValue(raw: unknown): bigint | null {
  if (typeof raw === "bigint") return raw >= 0n ? raw : null;
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0) return BigInt(raw);
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) return BigInt(trimmed);
  }
  return null;
}

export function parseFallbackSubsidyPolicy(
  raw: FallbackSubsidyPolicy | Record<string, unknown> | string | null | undefined,
): ParsedFallbackSubsidyPolicy | null {
  const parsed = parseJsonField<Record<string, unknown>>(
    raw as Record<string, unknown> | string | null | undefined,
    {},
  );
  if (!parsed || typeof parsed !== "object" || parsed.enabled !== true) return null;
  const maxPerReq = parseNonNegativeAtomsValue(parsed.max_subsidy_per_request_atoms);
  const maxPerHour = parseNonNegativeAtomsValue(parsed.max_subsidy_per_hour_atoms);
  if (maxPerReq === null || maxPerHour === null || maxPerReq <= 0n || maxPerHour <= 0n) {
    return null;
  }
  return {
    enabled: true,
    maxSubsidyPerRequestAtoms: maxPerReq,
    maxSubsidyPerHourAtoms: maxPerHour,
  };
}

export function parsePlatformSettings(
  settingRows: readonly { key: string; value: unknown }[],
): PlatformSettings {
  const settingsMap = new Map<string, unknown>(
    settingRows.map((row) => [row.key, parseJsonField(row.value, row.value)]),
  );
  const rawCurrency = settingsMap.get("default_settlement_currency");
  return {
    defaultSettlementCurrency:
      typeof rawCurrency === "string" && rawCurrency.length > 0 ? rawCurrency : "USD",
    globalMinBalanceUsdAtoms: parseBigIntSetting(
      settingsMap.get("global_min_balance_usd_atoms"),
      0n,
      0n,
    ),
    globalMinBalanceCnyAtoms: parseOptionalBigIntSetting(
      settingsMap.get("global_min_balance_cny_atoms"),
      0n,
    ),
    globalMinBalancePointsAtoms: parseBigIntSetting(
      settingsMap.get("global_min_balance_points_atoms"),
      0n,
      0n,
    ),
    reservationOutputCapTokens: parseOptionalBoundedIntSetting(
      settingsMap.get("reservation_output_cap_tokens"),
      64,
      1_000_000,
    ),
    defaultOrgRpm: parseOptionalBoundedIntSetting(
      settingsMap.get("default_org_rpm"),
      1,
      10_000_000,
    ),
    defaultOrgTpm: parseOptionalBigIntSetting(settingsMap.get("default_org_tpm"), 1n),
    gatewayIpAuthFailLimit:
      parseOptionalBoundedIntSetting(settingsMap.get("gateway_ip_auth_fail_limit"), 0, 100_000) ??
      30,
    gatewayIpAuthBlockSec:
      parseOptionalBoundedIntSetting(settingsMap.get("gateway_ip_auth_block_sec"), 10, 86_400) ??
      300,
    gatewayIpRpmLimit:
      parseOptionalBoundedIntSetting(settingsMap.get("gateway_ip_rpm_limit"), 0, 1_000_000) ?? 0,
  };
}

export function filterNonEmptyStrings(raw: string[] | null | undefined): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
}

export function parseOptionalObject<T extends Record<string, unknown>>(
  raw: T | string | null | undefined,
): T | undefined {
  const parsed = parseJsonField<T | Record<string, unknown>>(raw, {});
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  return Object.keys(parsed).length > 0 ? (parsed as T) : undefined;
}

const MAX_BOUNDARY_TIMER_MS = 2_000_000_000;
const BOUNDARY_TIMER_BUFFER_MS = 30;

export type BoundaryTimer = {
  schedule(delayMs: number | null | undefined, onFire: () => void): void;
  clear(): void;
};

export function createBoundaryTimer(): BoundaryTimer {
  let handle: ReturnType<typeof setTimeout> | null = null;
  const clear = () => {
    if (handle) {
      clearTimeout(handle);
      handle = null;
    }
  };
  return {
    schedule(delayMs, onFire) {
      clear();
      if (delayMs === null || delayMs === undefined || !Number.isFinite(delayMs) || delayMs <= 0) {
        return;
      }
      const waitMs = Math.min(
        MAX_BOUNDARY_TIMER_MS,
        Math.max(BOUNDARY_TIMER_BUFFER_MS, Math.ceil(delayMs) + BOUNDARY_TIMER_BUFFER_MS),
      );
      handle = setTimeout(() => {
        handle = null;
        onFire();
      }, waitMs);
      handle.unref();
    },
    clear,
  };
}
