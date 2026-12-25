import { randomBytes } from "node:crypto";
import { grantCreditInTx, type HydratedOrgBalance, type QuotaGuard } from "@gateway/billing";
import { GatewayError } from "@gateway/contracts";
import { fastUuidV7, type EnterpriseOnboardingMode, type OrganizationKind } from "@gateway/db";
import {
  convertAtomsByActiveFx,
  isCurrencyCode,
  type ActiveFxRateEntry,
  type CurrencyDecimalsMap,
  type SettlementCurrency,
} from "@gateway/kernel";
import type { SQL } from "bun";
import type { ConsoleDeps } from "./deps.ts";
import { parsePlatformSettingValue } from "./http.ts";

export function generateReferralCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(8);
  let out = "REF";
  for (const byte of bytes) {
    out += alphabet[byte % alphabet.length]!;
  }
  return out;
}

export function defaultPersonalOrgName(displayName: string): string {
  const trimmed = displayName.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 120) : "Personal";
}

export function generateOrganizationSlug(name: string, kind: OrganizationKind = "TEAM"): string {
  const base = name
    .toLowerCase()
    .replace(/['’]s(?![a-z0-9])/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  const suffix = randomBytes(4).toString("hex");
  const fallbackPrefix = kind === "PERSONAL" ? "personal" : "org";
  return base.length >= 2 ? `${base}-${suffix}` : `${fallbackPrefix}-${suffix}`;
}

export async function assertSettlementCurrencyEnabled(
  sql: SQL,
  currency: SettlementCurrency,
): Promise<SettlementCurrency> {
  const normalized = currency.trim().toUpperCase();
  if (!isCurrencyCode(normalized)) {
    throw new GatewayError(400, "unsupported_currency", `Invalid currency code: ${currency}`);
  }
  const [row] = await sql<{ code: string; settlement_enabled: boolean }[]>`
    SELECT code, settlement_enabled
    FROM public.currencies
    WHERE code = ${normalized}
  `;
  if (!row) {
    throw new GatewayError(400, "unsupported_currency", `Currency not found: ${normalized}`);
  }
  if (!row.settlement_enabled) {
    throw new GatewayError(
      400,
      "currency_disabled",
      `Currency is not enabled for settlement: ${normalized}`,
    );
  }
  return row.code;
}

export async function readDefaultSettlementCurrency(sql: SQL): Promise<SettlementCurrency> {
  const [row] = await sql<{ value: unknown }[]>`
    SELECT value FROM public.platform_settings WHERE key = 'default_settlement_currency'
  `;
  const raw = parsePlatformSettingValue(row?.value);
  const candidate = typeof raw === "string" ? raw.trim().toUpperCase() : "USD";
  if (isCurrencyCode(candidate)) {
    const [cur] = await sql<{ code: string }[]>`
      SELECT code
      FROM public.currencies
      WHERE code = ${candidate} AND settlement_enabled = true
    `;
    if (cur) return cur.code;
  }
  const [fallback] = await sql<{ code: string }[]>`
    SELECT code
    FROM public.currencies
    WHERE settlement_enabled = true
    ORDER BY (code = 'USD') DESC, code ASC
    LIMIT 1
  `;
  return fallback?.code ?? "USD";
}

function parsePositiveAtomsSetting(val: unknown): bigint {
  if (typeof val === "number" && Number.isInteger(val) && val > 0) return BigInt(val);
  if (typeof val === "string" && /^[1-9][0-9]*$/.test(val.trim())) return BigInt(val.trim());
  return 0n;
}

function parseNonNegativeAtomsSetting(val: unknown): bigint {
  if (typeof val === "number" && Number.isInteger(val) && val >= 0) return BigInt(val);
  if (typeof val === "string" && /^(0|[1-9][0-9]*)$/.test(val.trim())) return BigInt(val.trim());
  return 0n;
}

async function resolveDefaultMinBalanceAtoms(
  tx: SQL,
  settlementCurrency: SettlementCurrency,
): Promise<string> {
  const rows = await tx<{ key: string; value: unknown }[]>`
    SELECT key, value
    FROM public.platform_settings
    WHERE key IN ('default_min_balance_atoms', 'default_settlement_currency')
  `;
  const byKey = new Map(rows.map((r) => [r.key, parsePlatformSettingValue(r.value)]));
  const baseMinAtoms = parseNonNegativeAtomsSetting(byKey.get("default_min_balance_atoms"));
  if (baseMinAtoms <= 0n) return "0";

  const rawDefaultCur = byKey.get("default_settlement_currency");
  const candidateCur =
    typeof rawDefaultCur === "string" ? rawDefaultCur.trim().toUpperCase() : "USD";
  const defaultSettlementCurrency = isCurrencyCode(candidateCur) ? candidateCur : "USD";
  if (settlementCurrency === defaultSettlementCurrency) {
    return baseMinAtoms.toString();
  }

  const currencyRows = await tx<{ code: string; decimals: number }[]>`
    SELECT code, decimals
    FROM public.currencies
    WHERE code IN (${defaultSettlementCurrency}, ${settlementCurrency})
  `;
  const decimalsMutable: Record<string, number> = {};
  for (const row of currencyRows) {
    decimalsMutable[row.code] = Number(row.decimals);
  }
  if (
    !Object.hasOwn(decimalsMutable, defaultSettlementCurrency) ||
    !Object.hasOwn(decimalsMutable, settlementCurrency)
  ) {
    throw new GatewayError(
      400,
      "fx_rate_unavailable",
      `Currency metadata unavailable to convert default_min_balance_atoms from ${defaultSettlementCurrency} to ${settlementCurrency}`,
    );
  }
  const decimalsMap: CurrencyDecimalsMap = decimalsMutable;

  const fxRows = await tx<ActiveFxRateEntry[]>`
    SELECT base_currency, quote_currency, rate_numerator::text, rate_denominator::text
    FROM public.fx_rate_versions
    WHERE cancelled_at IS NULL
      AND effective_from <= now()
      AND (effective_to IS NULL OR effective_to > now())
    ORDER BY effective_from DESC, created_at DESC, id ASC
  `;
  const converted = convertAtomsByActiveFx({
    atoms: baseMinAtoms,
    fromCurrency: defaultSettlementCurrency,
    toCurrency: settlementCurrency,
    fxRows,
    decimalsMap,
    rounding: "floor",
  });
  if (converted === null) {
    throw new GatewayError(
      400,
      "fx_rate_unavailable",
      `No active FX rate available to convert default_min_balance_atoms from ${defaultSettlementCurrency} to ${settlementCurrency}`,
    );
  }
  return converted.toString();
}

export async function readSignupBonusAtoms(
  sql: SQL,
  currency: SettlementCurrency,
): Promise<bigint> {
  const normalized = currency.trim().toUpperCase();
  const specificKey = `signup_bonus_${normalized.toLowerCase()}_atoms`;
  const rows = await sql<{ key: string; value: unknown }[]>`
    SELECT key, value
    FROM public.platform_settings
    WHERE key IN (${specificKey}, 'signup_bonus_by_currency')
  `;
  const byKey = new Map(rows.map((r) => [r.key, parsePlatformSettingValue(r.value)]));
  const direct = parsePositiveAtomsSetting(byKey.get(specificKey));
  if (direct > 0n) return direct;
  const mapVal = byKey.get("signup_bonus_by_currency");
  if (mapVal && typeof mapVal === "object" && !Array.isArray(mapVal)) {
    const entry = (mapVal as Record<string, unknown>)[normalized];
    const mapped = parsePositiveAtomsSetting(entry);
    if (mapped > 0n) return mapped;
  }
  return 0n;
}

export async function resolveReferralOrgId(
  sql: SQL,
  referralCode: string | undefined,
): Promise<string | null> {
  if (!referralCode) return null;
  const trimmed = referralCode.trim();
  if (!trimmed) return null;
  const [row] = await sql<{ id: string }[]>`
    SELECT id FROM public.organizations WHERE referral_code = ${trimmed} AND disabled = false
  `;
  return row?.id ?? null;
}

export async function readEnterpriseOnboardingMode(sql: SQL): Promise<EnterpriseOnboardingMode> {
  const [row] = await sql<{ value: unknown }[]>`
    SELECT value FROM public.platform_settings WHERE key = 'enterprise_onboarding_mode'
  `;
  const raw = parsePlatformSettingValue(row?.value);
  if (raw === "AUTO" || raw === "APPROVAL" || raw === "ADMIN_ONLY") {
    return raw;
  }
  return "APPROVAL";
}

export async function createOrgWithWalletInTx(
  tx: SQL,
  input: {
    readonly ownerUserId: string;
    readonly name: string;
    readonly slug?: string | undefined;
    readonly kind: OrganizationKind;
    readonly settlementCurrency: SettlementCurrency;
    readonly isInternal?: boolean | undefined;
    readonly referredByOrgId?: string | null | undefined;
    readonly customerGroupId?: string | null | undefined;
    readonly minBalanceAtoms?: string | undefined;
    readonly maxConcurrency?: number | undefined;
    readonly allowedIpCidrs?: readonly string[] | undefined;
    readonly enforceIpAllowlistOnConsole?: boolean | undefined;
    readonly allowMemberKeyCreation?: boolean | undefined;
    readonly rpmLimit?: number | null | undefined;
    readonly tpmLimit?: number | null | undefined;
  },
): Promise<{ readonly id: string; readonly slug: string; readonly referralCode: string }> {
  const settlementCurrency = await assertSettlementCurrencyEnabled(tx, input.settlementCurrency);
  const resolvedMinBalanceAtoms =
    input.minBalanceAtoms !== undefined
      ? input.minBalanceAtoms
      : await resolveDefaultMinBalanceAtoms(tx, settlementCurrency);
  const id = fastUuidV7();
  const slug = input.slug ?? generateOrganizationSlug(input.name, input.kind);
  const referralCode = generateReferralCode();
  const allowedIpCidrs = input.allowedIpCidrs ? [...input.allowedIpCidrs] : [];
  const allowMemberKeyCreation =
    input.kind === "PERSONAL" ? true : (input.allowMemberKeyCreation ?? true);
  await tx`
    INSERT INTO public.organizations (
      id, name, slug, kind, settlement_currency, referral_code, referred_by_org_id,
      customer_group_id, min_balance_atoms, max_concurrency,
      allowed_ip_cidrs, enforce_ip_allowlist_on_console, allow_member_key_creation,
      rpm_limit, tpm_limit, is_internal
    )
    VALUES (
      ${id}::uuid,
      ${input.name},
      ${slug},
      ${input.kind},
      ${settlementCurrency},
      ${referralCode},
      ${input.referredByOrgId ?? null}::uuid,
      ${input.customerGroupId ?? null},
      ${resolvedMinBalanceAtoms}::bigint,
      ${input.maxConcurrency ?? 50},
      ${tx.array(allowedIpCidrs, "TEXT")}::text[],
      ${input.enforceIpAllowlistOnConsole ?? false},
      ${allowMemberKeyCreation},
      ${input.rpmLimit ?? null},
      ${input.tpmLimit !== undefined && input.tpmLimit !== null ? String(input.tpmLimit) : null}::bigint,
      ${input.isInternal ?? false}
    )
  `;
  await tx`
    INSERT INTO public.org_members (organization_id, user_id, role)
    VALUES (${id}::uuid, ${input.ownerUserId}::uuid, 'OWNER')
  `;
  await tx`
    INSERT INTO public.wallets (organization_id, currency)
    VALUES (${id}::uuid, ${settlementCurrency})
  `;
  return { id, slug, referralCode };
}

export async function maybeApplySignupBonusInTx(
  tx: SQL,
  organizationId: string,
  currency: SettlementCurrency,
): Promise<HydratedOrgBalance | null> {
  const bonus = await readSignupBonusAtoms(tx, currency);
  if (bonus <= 0n) return null;
  const granted = await grantCreditInTx(tx, {
    organizationId,
    source: "SIGNUP_BONUS",
    amountAtoms: bonus,
    idempotencyKey: `signup_bonus:${organizationId}`,
    referenceType: "signup_bonus",
    referenceId: organizationId,
  });
  return granted.syncSnapshot;
}

export async function syncSignupBonusBalanceBestEffort(
  quotaGuard: QuotaGuard,
  snapshot: HydratedOrgBalance | null,
): Promise<void> {
  if (!snapshot) return;
  try {
    await quotaGuard.syncBalance(snapshot);
  } catch (error) {
    console.error(
      JSON.stringify({
        service: "console-api",
        event: "signup_bonus_sync_failed",
        organization_id: snapshot.organizationId,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}

export async function maybeApplySignupBonus(
  deps: ConsoleDeps,
  organizationId: string,
  currency: SettlementCurrency,
): Promise<void> {
  const snapshot = await deps.db.begin("isolation level read committed", (tx) =>
    maybeApplySignupBonusInTx(tx, organizationId, currency),
  );
  await syncSignupBonusBalanceBestEffort(deps.quotaGuard, snapshot);
}
