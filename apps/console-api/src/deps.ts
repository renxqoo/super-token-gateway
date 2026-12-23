import { randomBytes } from "node:crypto";
import {
  createMemoryQuotaGuard,
  createRedisQuotaGuard,
  grantCredit,
  type QuotaGuard,
} from "@gateway/billing";
import { GatewayError, type AuthSessionResponse, type AuthUserView } from "@gateway/contracts";
type AuthSessionInfo = AuthSessionResponse["session"];
import {
  createDbPool,
  fastUuidV7,
  type EnterpriseOnboardingMode,
  type OrganizationKind,
} from "@gateway/db";
import { convertAtomsWithFx, isCurrencyCode, type SettlementCurrency } from "@gateway/kernel";
import {
  createAlipayAdapter,
  createEpayAdapter,
  createPaymentsService,
  createStripeAdapter,
  createWechatAdapter,
  type PaymentAdapter,
  type PaymentsService,
} from "@gateway/payments";
import type { SQL } from "bun";
import type { ConsoleConfig } from "./config.ts";
import { parsePlatformSettingValue } from "./http.ts";
import { createOAuthStateStore, type OAuthFetchFn, type OAuthStateStore } from "./oauth.ts";
import {
  createAuthRateLimiter,
  createGatewayInvalidator,
  type AuthRateLimiter,
  type GatewayInvalidator,
} from "./security.ts";

export type AuthContext = {
  readonly user: AuthUserView;
  readonly session: AuthSessionInfo;
};

export type ConsoleEnv = {
  Bindings: {
    peerIp?: string | undefined;
  };
  Variables: {
    auth?: AuthContext | undefined;
    clientIp?: string | undefined;
  };
};

export type ConsoleMetrics = {
  clientRequests: number;
  adminRequests: number;
  webhookRequests: number;
  oauthLogins: number;
  renderPrometheus(): string;
};

export function createConsoleMetrics(): ConsoleMetrics {
  const metrics: ConsoleMetrics = {
    clientRequests: 0,
    adminRequests: 0,
    webhookRequests: 0,
    oauthLogins: 0,
    renderPrometheus() {
      return [
        "# HELP stg_console_client_requests_total Total client API requests.",
        "# TYPE stg_console_client_requests_total counter",
        `stg_console_client_requests_total ${metrics.clientRequests}`,
        "# HELP stg_console_admin_requests_total Total admin API requests.",
        "# TYPE stg_console_admin_requests_total counter",
        `stg_console_admin_requests_total ${metrics.adminRequests}`,
        "# HELP stg_console_webhook_requests_total Total payment webhook requests.",
        "# TYPE stg_console_webhook_requests_total counter",
        `stg_console_webhook_requests_total ${metrics.webhookRequests}`,
        "# HELP stg_console_oauth_logins_total Total completed OAuth logins.",
        "# TYPE stg_console_oauth_logins_total counter",
        `stg_console_oauth_logins_total ${metrics.oauthLogins}`,
        "",
      ].join("\n");
    },
  };
  return metrics;
}

export type ConsoleDeps = {
  readonly config: ConsoleConfig;
  readonly db: SQL;
  readonly ownsDb: boolean;
  readonly quotaGuard: QuotaGuard;
  readonly ownsQuotaGuard: boolean;
  readonly invalidator: GatewayInvalidator;
  readonly authRateLimiter: AuthRateLimiter;
  readonly payments: PaymentsService;
  readonly oauthStateStore: OAuthStateStore;
  readonly oauthFetch?: OAuthFetchFn | undefined;
  readonly playgroundFetch?: typeof fetch | undefined;
  readonly upstreamFetch?: typeof fetch | undefined;
  readonly metrics: ConsoleMetrics;
};

export type CreateConsoleDepsOptions = {
  readonly config: ConsoleConfig;
  readonly db?: SQL | undefined;
  readonly quotaGuard?: QuotaGuard | undefined;
  readonly authRateLimiter?: AuthRateLimiter | undefined;
  readonly paymentAdapters?:
    Readonly<Partial<Record<"stripe" | "alipay" | "wechat" | "epay", PaymentAdapter>>> | undefined;
  readonly oauthFetch?: OAuthFetchFn | undefined;
  readonly playgroundFetch?: typeof fetch | undefined;
  readonly upstreamFetch?: typeof fetch | undefined;
};

export function createConsoleDeps(options: CreateConsoleDepsOptions): ConsoleDeps {
  const { config } = options;
  const ownsDb = !options.db;
  const db =
    options.db ?? createDbPool(config.databaseUrl, "console", { max: config.dbMaxConnections });
  const ownsQuotaGuard = !options.quotaGuard;
  const quotaGuard =
    options.quotaGuard ??
    (config.redisUrl
      ? createRedisQuotaGuard(config.redisUrl, { keyPrefix: config.redisKeyPrefix })
      : createMemoryQuotaGuard());
  const invalidator = createGatewayInvalidator({
    quotaGuard,
    redisUrl: config.redisUrl,
    redisKeyPrefix: config.redisKeyPrefix,
  });
  const authRateLimiter =
    options.authRateLimiter ??
    createAuthRateLimiter({
      redisUrl: config.redisUrl,
      redisKeyPrefix: config.redisKeyPrefix,
    });

  const adapters: Partial<Record<"stripe" | "alipay" | "wechat" | "epay", PaymentAdapter>> = {
    ...(config.payments.stripe ? { stripe: createStripeAdapter(config.payments.stripe) } : {}),
    ...(config.payments.alipay ? { alipay: createAlipayAdapter(config.payments.alipay) } : {}),
    ...(config.payments.wechat ? { wechat: createWechatAdapter(config.payments.wechat) } : {}),
    ...(config.payments.epay ? { epay: createEpayAdapter(config.payments.epay) } : {}),
    ...options.paymentAdapters,
  };
  const payments = createPaymentsService({ db, quotaGuard, adapters });
  const oauthStateStore = createOAuthStateStore({
    redisUrl: config.redisUrl,
    redisKeyPrefix: config.redisKeyPrefix,
  });
  const metrics = createConsoleMetrics();

  return {
    config,
    db,
    ownsDb,
    quotaGuard,
    ownsQuotaGuard,
    invalidator,
    authRateLimiter,
    payments,
    oauthStateStore,
    oauthFetch: options.oauthFetch,
    playgroundFetch: options.playgroundFetch,
    upstreamFetch: options.upstreamFetch,
    metrics,
  };
}

export function generateReferralCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(8);
  let out = "REF";
  for (const byte of bytes) {
    out += alphabet[byte % alphabet.length]!;
  }
  return out;
}

export function generateOrganizationSlug(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  const suffix = randomBytes(4).toString("hex");
  return base.length >= 2 ? `${base}-${suffix}` : `org-${suffix}`;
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
  const decimalsByCode = new Map(currencyRows.map((r) => [r.code, Number(r.decimals)]));
  const baseDecimals = decimalsByCode.get(defaultSettlementCurrency);
  const quoteDecimals = decimalsByCode.get(settlementCurrency);
  if (baseDecimals === undefined || quoteDecimals === undefined) return "0";

  const [directFx] = await tx<{ rate_numerator: string; rate_denominator: string }[]>`
    SELECT rate_numerator::text, rate_denominator::text
    FROM public.fx_rate_versions
    WHERE base_currency = ${defaultSettlementCurrency}
      AND quote_currency = ${settlementCurrency}
      AND cancelled_at IS NULL
      AND effective_from <= now()
      AND (effective_to IS NULL OR effective_to > now())
    ORDER BY effective_from DESC, created_at DESC
    LIMIT 1
  `;
  if (directFx) {
    return convertAtomsWithFx({
      atoms: baseMinAtoms,
      rateNumerator: BigInt(directFx.rate_numerator),
      rateDenominator: BigInt(directFx.rate_denominator),
      baseDecimals,
      quoteDecimals,
      rounding: "floor",
    }).toString();
  }

  const [inverseFx] = await tx<{ rate_numerator: string; rate_denominator: string }[]>`
    SELECT rate_numerator::text, rate_denominator::text
    FROM public.fx_rate_versions
    WHERE base_currency = ${settlementCurrency}
      AND quote_currency = ${defaultSettlementCurrency}
      AND cancelled_at IS NULL
      AND effective_from <= now()
      AND (effective_to IS NULL OR effective_to > now())
    ORDER BY effective_from DESC, created_at DESC
    LIMIT 1
  `;
  if (inverseFx) {
    return convertAtomsWithFx({
      atoms: baseMinAtoms,
      rateNumerator: BigInt(inverseFx.rate_denominator),
      rateDenominator: BigInt(inverseFx.rate_numerator),
      baseDecimals,
      quoteDecimals,
      rounding: "floor",
    }).toString();
  }

  return "0";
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
  const slug = input.slug ?? generateOrganizationSlug(input.name);
  const referralCode = generateReferralCode();
  const allowedIpCidrs = input.allowedIpCidrs ? [...input.allowedIpCidrs] : [];
  await tx`
    INSERT INTO public.organizations (
      id, name, slug, kind, settlement_currency, referral_code, referred_by_org_id,
      customer_group_id, min_balance_atoms, max_concurrency,
      allowed_ip_cidrs, enforce_ip_allowlist_on_console, rpm_limit, tpm_limit, is_internal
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

export async function maybeApplySignupBonus(
  deps: ConsoleDeps,
  organizationId: string,
  currency: SettlementCurrency,
): Promise<void> {
  const bonus = await readSignupBonusAtoms(deps.db, currency);
  if (bonus <= 0n) return;
  await grantCredit(deps.db, deps.quotaGuard, {
    organizationId,
    source: "SIGNUP_BONUS",
    amountAtoms: bonus,
    idempotencyKey: `signup_bonus:${organizationId}`,
    referenceType: "signup_bonus",
    referenceId: organizationId,
  });
}
