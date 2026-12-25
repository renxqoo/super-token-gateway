import {
  atomsSchema,
  currencySchema,
  enterpriseOnboardingModeSchema,
  GatewayError,
  positiveAtomsSchema,
  settlementCurrencySchema,
} from "@gateway/contracts";
import { fastUuidV7 } from "@gateway/db";
import { reduceRational } from "@gateway/kernel";
import { encryptWithKeyring } from "@gateway/runtime";
import type { SQL } from "bun";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import { assertSettlementCurrencyEnabled } from "../org-provisioning.ts";
import {
  getClientIp,
  parseJsonBody,
  parsePlatformSettingValue,
  parsePositiveBigInt,
  TS_ISO_FMT,
  TS_ISO_US_FMT,
  writeAuditLog,
} from "../http.ts";
import { createSessionMiddleware } from "../security.ts";

const updatePlatformSettingsSchema = z
  .object({
    default_settlement_currency: settlementCurrencySchema.optional(),
    reporting_base_currency: currencySchema.optional(),
    points_per_usd: z.number().int().min(1).max(1_000_000_000).optional(),
    signup_bonus_usd_atoms: atomsSchema.optional(),
    signup_bonus_cny_atoms: atomsSchema.optional(),
    signup_bonus_points_atoms: atomsSchema.optional(),
    signup_bonus_by_currency: z.record(currencySchema, atomsSchema).optional(),
    referral_rate_bps: z.number().int().min(0).max(10_000).optional(),
    global_min_balance_usd_atoms: atomsSchema.optional(),
    global_min_balance_cny_atoms: atomsSchema.optional(),
    global_min_balance_points_atoms: atomsSchema.optional(),
    default_min_balance_atoms: atomsSchema.optional(),
    reservation_output_cap_tokens: z.number().int().min(64).max(1_000_000).optional(),
    smtp_enabled: z.boolean().optional(),
    smtp_host: z.string().trim().max(255).nullable().optional(),
    smtp_port: z.number().int().min(1).max(65_535).nullable().optional(),
    smtp_user: z.string().trim().max(255).nullable().optional(),
    smtp_pass: z.string().max(512).nullable().optional(),
    smtp_from: z.string().trim().max(254).nullable().optional(),
    smtp_secure: z.boolean().optional(),
    usage_monitor_error_burst_threshold: z.number().int().min(1).max(1_000_000).optional(),
    usage_monitor_spend_spike_multiplier: z.number().min(1).max(1_000).optional(),
    usage_monitor_spend_spike_min_atoms: positiveAtomsSchema.optional(),
    usage_monitor_high_reject_rate_bps: z.number().int().min(100).max(10_000).optional(),
    usage_monitor_high_reject_min_requests: z.number().int().min(1).max(1_000_000).optional(),
    usage_monitor_ip_block_burst_threshold: z.number().int().min(1).max(1_000_000).optional(),
    default_org_rpm: z.number().int().min(1).max(10_000_000).nullable().optional(),
    default_org_tpm: z.number().int().min(1).max(9_007_199_254_740_991).nullable().optional(),
    gateway_ip_auth_fail_limit: z.number().int().min(0).max(100_000).optional(),
    gateway_ip_auth_block_sec: z.number().int().min(10).max(86_400).optional(),
    gateway_ip_rpm_limit: z.number().int().min(0).max(1_000_000).optional(),
    enterprise_onboarding_mode: enterpriseOnboardingModeSchema.optional(),
  })
  .strict();

type ActiveSettingFxRow = {
  rate_numerator: string;
  rate_denominator: string;
  effective_from: string;
};

type EffectiveFxEntry = {
  readonly rate_numerator: string;
  readonly rate_denominator: string;
  readonly source: "fx_rate_versions" | "fallback";
  readonly effective_from: string | null;
};

type EffectiveCnyFxEntry = {
  readonly rate_numerator: string;
  readonly rate_denominator: string;
  readonly source: "fx_rate_versions" | "none";
  readonly effective_from: string | null;
};

type EffectiveFxPayload = {
  readonly usd_to_points: EffectiveFxEntry;
  readonly usd_to_cny: EffectiveCnyFxEntry | null;
};

const MAX_POINTS_PER_USD = 1_000_000_000n;

function toSafePointsPerUsdInt(numerator: bigint, denominator: bigint): number {
  const halfDen = denominator / 2n;
  const rounded = (numerator + halfDen) / denominator;
  if (rounded < 1n) return 1;
  if (rounded > MAX_POINTS_PER_USD) return Number(MAX_POINTS_PER_USD);
  return Number(rounded);
}

function formatSettingsRows(
  rows: readonly { key: string; value: unknown }[],
): Record<string, unknown> {
  const settings: Record<string, unknown> = {};
  for (const row of rows) {
    if (row.key === "cny_per_usd_bps") continue;
    const val = parsePlatformSettingValue(row.value);
    if (row.key === "smtp_pass") {
      settings.smtp_pass_configured = typeof val === "string" && val.length > 0;
      continue;
    }
    if (row.key.endsWith("_atoms") && (typeof val === "number" || typeof val === "bigint")) {
      settings[row.key] = String(val);
      continue;
    }
    settings[row.key] = val;
  }
  return settings;
}

async function queryActivePairFx(
  sql: SQL,
  baseCurrency: string,
  quoteCurrency: string,
): Promise<ActiveSettingFxRow | null> {
  const [row] = await sql<ActiveSettingFxRow[]>`
    SELECT
      rate_numerator::text,
      rate_denominator::text,
      to_char(effective_from AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS effective_from
    FROM public.fx_rate_versions
    WHERE base_currency = ${baseCurrency}
      AND quote_currency = ${quoteCurrency}
      AND cancelled_at IS NULL
      AND effective_from <= now()
      AND (effective_to IS NULL OR effective_to > now())
    ORDER BY effective_from DESC, created_at DESC
    LIMIT 1
  `;
  return row ?? null;
}

async function loadSettingsWithEffectiveFx(sql: SQL): Promise<{
  readonly settings: Record<string, unknown>;
  readonly effective_fx: EffectiveFxPayload;
}> {
  const [rows, usdToPoints, usdToCny] = await Promise.all([
    sql<{ key: string; value: unknown }[]>`
      SELECT key, value
      FROM public.platform_settings
      ORDER BY key ASC
    `,
    queryActivePairFx(sql, "USD", "POINTS"),
    queryActivePairFx(sql, "USD", "CNY"),
  ]);

  const settings = formatSettingsRows(rows);
  if (
    settings.enterprise_onboarding_mode !== "AUTO" &&
    settings.enterprise_onboarding_mode !== "APPROVAL" &&
    settings.enterprise_onboarding_mode !== "ADMIN_ONLY"
  ) {
    settings.enterprise_onboarding_mode = "APPROVAL";
  }
  const fallbackPoints = parsePositiveBigInt(settings.points_per_usd, 1000n);

  let usdToPointsView: EffectiveFxEntry;
  if (usdToPoints) {
    const reduced = reduceRational(
      BigInt(usdToPoints.rate_numerator),
      BigInt(usdToPoints.rate_denominator),
    );
    settings.points_per_usd = toSafePointsPerUsdInt(reduced.numerator, reduced.denominator);
    usdToPointsView = {
      rate_numerator: usdToPoints.rate_numerator,
      rate_denominator: usdToPoints.rate_denominator,
      source: "fx_rate_versions",
      effective_from: usdToPoints.effective_from,
    };
  } else {
    settings.points_per_usd = toSafePointsPerUsdInt(fallbackPoints, 1n);
    usdToPointsView = {
      rate_numerator: fallbackPoints.toString(),
      rate_denominator: "1",
      source: "fallback",
      effective_from: null,
    };
  }

  const usdToCnyView: EffectiveCnyFxEntry | null = usdToCny
    ? {
        rate_numerator: usdToCny.rate_numerator,
        rate_denominator: usdToCny.rate_denominator,
        source: "fx_rate_versions",
        effective_from: usdToCny.effective_from,
      }
    : null;

  return {
    settings,
    effective_fx: {
      usd_to_points: usdToPointsView,
      usd_to_cny: usdToCnyView,
    },
  };
}

export function registerAdminSettingsRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/settings", requireAdmin, async (c) => {
    return c.json(await loadSettingsWithEffectiveFx(deps.db));
  });

  app.patch("/admin/v1/settings", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, updatePlatformSettingsSchema);
    const entries = Object.entries(input).filter(([, value]) => value !== undefined);
    if (entries.length === 0) {
      throw new GatewayError(400, "validation_error", "At least one setting must be provided");
    }
    const ip = getClientIp(c);
    await deps.db.begin("isolation level read committed", async (tx) => {
      if (input.default_settlement_currency !== undefined) {
        await assertSettlementCurrencyEnabled(tx, input.default_settlement_currency);
      }
      if (input.reporting_base_currency !== undefined) {
        const [cur] = await tx<{ code: string }[]>`
          SELECT code FROM public.currencies WHERE code = ${input.reporting_base_currency}
        `;
        if (!cur) {
          throw new GatewayError(
            404,
            "currency_not_found",
            `Reporting base currency not found: ${input.reporting_base_currency}`,
          );
        }
      }
      const auditPayload: Record<string, unknown> = {};
      for (const [key, rawValue] of entries) {
        const storedValue =
          key === "smtp_pass" && typeof rawValue === "string" && rawValue.length > 0
            ? encryptWithKeyring(
                rawValue,
                deps.config.encryptionKeyring,
                "platform_setting:smtp_pass",
              )
            : rawValue;
        await tx`
          INSERT INTO public.platform_settings (key, value, updated_at)
          VALUES (${key}, ${tx.json(storedValue)}, now())
          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
        `;
        auditPayload[key] = key === "smtp_pass" ? (rawValue ? "[REDACTED]" : null) : rawValue;
      }

      if (input.points_per_usd !== undefined) {
        const [pointsCurrency] = await tx<{ code: string }[]>`
          SELECT code FROM public.currencies WHERE code = 'POINTS'
        `;
        if (!pointsCurrency) {
          throw new GatewayError(404, "currency_not_found", "Currency not found: POINTS");
        }
        const [nowRow] = await tx<{ effective_from: string }[]>`
          SELECT to_char(now() AT TIME ZONE 'UTC', ${TS_ISO_US_FMT}) AS effective_from
        `;
        const effectiveFrom = nowRow!.effective_from;
        const rateNumerator = String(input.points_per_usd);
        const rateDenominator = "1";
        const fxId = fastUuidV7();
        const sourceDigest = new Bun.CryptoHasher("sha256")
          .update(
            JSON.stringify({
              base_currency: "USD",
              quote_currency: "POINTS",
              rate_numerator: rateNumerator,
              rate_denominator: rateDenominator,
              effective_from: effectiveFrom,
              effective_to: null,
            }),
          )
          .digest("hex");
        await tx`
          UPDATE public.fx_rate_versions
          SET cancelled_at = now()
          WHERE base_currency = 'USD'
            AND quote_currency = 'POINTS'
            AND cancelled_at IS NULL
            AND effective_from = ${effectiveFrom}::timestamptz
        `;
        await tx`
          INSERT INTO public.fx_rate_versions (
            id, base_currency, quote_currency, rate_numerator, rate_denominator,
            effective_from, effective_to, source_digest
          )
          VALUES (
            ${fxId}::uuid,
            'USD',
            'POINTS',
            ${rateNumerator}::numeric,
            ${rateDenominator}::numeric,
            ${effectiveFrom}::timestamptz,
            NULL,
            ${sourceDigest}
          )
        `;
      }

      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "settings.update",
        targetType: "platform_settings",
        targetId: "global",
        payload: auditPayload,
        ip,
      });
    });
    await deps.invalidator.bumpConfigEpoch();
    return c.json(await loadSettingsWithEffectiveFx(deps.db));
  });
}
