import {
  cancelFxRateVersionInputSchema,
  createCurrencyInputSchema,
  createFxRateVersionInputSchema,
  currencySchema,
  fxRateVersionsQuerySchema,
  GatewayError,
  updateCurrencyInputSchema,
  type CurrencyView,
  type FxRateVersionView,
} from "@gateway/contracts";
import { fastUuidV7 } from "@gateway/db";
import { reduceRational, validateFxRateVersion } from "@gateway/kernel";
import type { SQL } from "bun";
import type { Hono } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  createSqlUpdateBuilder,
  extractPgCode,
  getClientIp,
  parseJsonBody,
  parseOptionalJsonBody,
  parsePlatformSettingValue,
  parseQuery,
  requireUuid,
  TS_ISO_FMT,
  writeAuditLog,
} from "../http.ts";
import { createSessionMiddleware } from "../security.ts";

const CURRENCY_COLUMNS = `
  code,
  name,
  symbol,
  decimals,
  minor_digits,
  kind,
  settlement_enabled,
  fiat_payment_enabled,
  to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at
`;

const FX_COLUMNS = `
  id,
  base_currency,
  quote_currency,
  rate_numerator::text,
  rate_denominator::text,
  to_char(effective_from AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS effective_from,
  to_char(effective_to AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS effective_to,
  to_char(cancelled_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS cancelled_at,
  source_digest,
  to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at
`;

function parseCurrencyCodeParam(raw: string): string {
  const normalized = raw.trim().toUpperCase();
  const parsed = currencySchema.safeParse(normalized);
  if (!parsed.success) {
    throw new GatewayError(400, "invalid_currency_code", `Invalid currency code: ${raw}`);
  }
  return parsed.data;
}

async function isCurrencyInUse(sql: SQL, code: string): Promise<boolean> {
  const [row] = await sql<{ in_use: boolean }[]>`
    SELECT (
      EXISTS (SELECT 1 FROM public.organizations WHERE settlement_currency = ${code} LIMIT 1)
      OR EXISTS (SELECT 1 FROM public.wallets WHERE currency = ${code} LIMIT 1)
      OR EXISTS (SELECT 1 FROM public.usage_daily_rollups WHERE customer_currency = ${code} LIMIT 1)
      OR EXISTS (SELECT 1 FROM public.usage_charges_archived_months WHERE currency = ${code} LIMIT 1)
      OR EXISTS (SELECT 1 FROM public.price_versions WHERE currency = ${code} LIMIT 1)
      OR EXISTS (
        SELECT 1 FROM public.fx_rate_versions
        WHERE base_currency = ${code} OR quote_currency = ${code}
        LIMIT 1
      )
      OR EXISTS (
        SELECT 1 FROM public.plans
        WHERE currency = ${code} OR price_fiat_currency = ${code}
        LIMIT 1
      )
      OR EXISTS (SELECT 1 FROM public.subscriptions WHERE currency = ${code} LIMIT 1)
      OR EXISTS (
        SELECT 1 FROM public.payment_orders
        WHERE fiat_currency = ${code} OR credit_currency = ${code}
        LIMIT 1
      )
      OR EXISTS (SELECT 1 FROM public.invoices WHERE currency = ${code} LIMIT 1)
      OR EXISTS (SELECT 1 FROM public.redeem_codes WHERE currency = ${code} LIMIT 1)
      OR EXISTS (SELECT 1 FROM public.referral_rewards WHERE currency = ${code} LIMIT 1)
      OR EXISTS (SELECT 1 FROM public.enterprise_member_allocations WHERE currency = ${code} LIMIT 1)
      OR EXISTS (SELECT 1 FROM public.channels WHERE soft_budget_currency = ${code} LIMIT 1)
      OR EXISTS (SELECT 1 FROM public.wallet_grants WHERE currency = ${code} LIMIT 1)
      OR EXISTS (SELECT 1 FROM public.wallet_transactions WHERE currency = ${code} LIMIT 1)
      OR EXISTS (SELECT 1 FROM public.api_key_spend_buckets WHERE currency = ${code} LIMIT 1)
      OR EXISTS (
        SELECT 1 FROM public.usage_charges
        WHERE customer_currency = ${code} OR supplier_currency = ${code}
        LIMIT 1
      )
    ) AS in_use
  `;
  return row?.in_use === true;
}

async function isCurrencyReferencedBySettings(sql: SQL, code: string): Promise<boolean> {
  const rows = await sql<{ key: string; value: unknown }[]>`
    SELECT key, value
    FROM public.platform_settings
    WHERE key IN ('default_settlement_currency', 'reporting_base_currency')
  `;
  for (const row of rows) {
    const val = parsePlatformSettingValue(row.value);
    if (typeof val === "string" && val.trim().toUpperCase() === code) {
      return true;
    }
  }
  return false;
}

export function registerClientCurrencyRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  app.get("/api/v1/currencies", async (c) => {
    const rows = await deps.db.unsafe<CurrencyView[]>(
      `SELECT ${CURRENCY_COLUMNS}
       FROM public.currencies
       WHERE settlement_enabled = true OR fiat_payment_enabled = true
       ORDER BY code ASC`,
    );
    return c.json({ items: rows });
  });
}

export function registerAdminCurrencyRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/currencies", requireAdmin, async (c) => {
    const rows = await deps.db.unsafe<CurrencyView[]>(
      `SELECT ${CURRENCY_COLUMNS} FROM public.currencies ORDER BY code ASC`,
    );
    return c.json({ items: rows });
  });

  app.post("/admin/v1/currencies", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, createCurrencyInputSchema);
    if (input.minor_digits > input.decimals) {
      throw new GatewayError(
        400,
        "validation_error",
        "minor_digits must be less than or equal to decimals",
      );
    }
    const ip = getClientIp(c);
    let currency: CurrencyView;
    try {
      currency = await deps.db.begin("isolation level read committed", async (tx) => {
        const [row] = await tx.unsafe<CurrencyView[]>(
          `INSERT INTO public.currencies (
             code, name, symbol, decimals, minor_digits, kind,
             settlement_enabled, fiat_payment_enabled
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING ${CURRENCY_COLUMNS}`,
          [
            input.code,
            input.name,
            input.symbol,
            input.decimals,
            input.minor_digits,
            input.kind,
            input.settlement_enabled,
            input.fiat_payment_enabled,
          ],
        );
        await writeAuditLog(tx, {
          actorUserId: auth.user.id,
          action: "currency.create",
          targetType: "currency",
          targetId: input.code,
          payload: {
            code: input.code,
            name: input.name,
            symbol: input.symbol,
            decimals: input.decimals,
            minor_digits: input.minor_digits,
            kind: input.kind,
            settlement_enabled: input.settlement_enabled,
            fiat_payment_enabled: input.fiat_payment_enabled,
          },
          ip,
        });
        return row!;
      });
    } catch (error) {
      if (extractPgCode(error) === "23505") {
        throw new GatewayError(409, "currency_exists", `Currency already exists: ${input.code}`);
      }
      throw error;
    }
    await deps.invalidator.bumpConfigEpoch();
    return c.json({ currency }, 201);
  });

  app.patch("/admin/v1/currencies/:code", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const code = parseCurrencyCodeParam(c.req.param("code"));
    const input = await parseJsonBody(c, updateCurrencyInputSchema);
    const ip = getClientIp(c);

    const currency = await deps.db.begin("isolation level read committed", async (tx) => {
      const [existing] = await tx<
        { code: string; kind: "FIAT" | "VIRTUAL"; decimals: number; minor_digits: number }[]
      >`
        SELECT code, kind, decimals, minor_digits
        FROM public.currencies
        WHERE code = ${code}
        FOR UPDATE
      `;
      if (!existing) {
        throw new GatewayError(404, "currency_not_found", `Currency not found: ${code}`);
      }
      if (existing.kind === "VIRTUAL" && input.fiat_payment_enabled === true) {
        throw new GatewayError(
          400,
          "validation_error",
          "VIRTUAL currencies cannot enable fiat_payment_enabled",
        );
      }
      const currentDecimals = Number(existing.decimals);
      const currentMinorDigits = Number(existing.minor_digits);
      const nextDecimals = input.decimals ?? currentDecimals;
      const nextMinorDigits = input.minor_digits ?? currentMinorDigits;
      if (nextMinorDigits > nextDecimals) {
        throw new GatewayError(
          400,
          "validation_error",
          "minor_digits must be less than or equal to decimals",
        );
      }
      const decimalsChanged = nextDecimals !== currentDecimals;
      const minorDigitsChanged = nextMinorDigits !== currentMinorDigits;
      if (decimalsChanged || minorDigitsChanged) {
        const inUse = await isCurrencyInUse(tx, code);
        if (inUse) {
          throw new GatewayError(
            409,
            "currency_in_use",
            `Cannot modify decimals or minor_digits for referenced currency: ${code}`,
          );
        }
      }
      if (input.settlement_enabled === false) {
        const inSettings = await isCurrencyReferencedBySettings(tx, code);
        if (inSettings) {
          throw new GatewayError(
            409,
            "currency_in_use",
            `Cannot disable settlement for currency referenced by platform settings: ${code}`,
          );
        }
      }

      const update = createSqlUpdateBuilder();
      if (input.name !== undefined) update.set("name", input.name);
      if (input.symbol !== undefined) update.set("symbol", input.symbol);
      if (input.decimals !== undefined) update.set("decimals", input.decimals);
      if (input.minor_digits !== undefined) update.set("minor_digits", input.minor_digits);
      if (input.settlement_enabled !== undefined) {
        update.set("settlement_enabled", input.settlement_enabled);
      }
      if (input.fiat_payment_enabled !== undefined) {
        update.set("fiat_payment_enabled", input.fiat_payment_enabled);
      }
      if (update.isEmpty()) {
        throw new GatewayError(400, "validation_error", "At least one field must be provided");
      }

      const codeParam = update.addParam(code);
      const [row] = await tx.unsafe<CurrencyView[]>(
        `UPDATE public.currencies
         SET ${update.toSetClause()}
         WHERE code = ${codeParam}
         RETURNING ${CURRENCY_COLUMNS}`,
        update.params,
      );
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "currency.update",
        targetType: "currency",
        targetId: code,
        payload: { updated_fields: Object.keys(input) },
        ip,
      });
      return row!;
    });

    await deps.invalidator.bumpConfigEpoch();
    return c.json({ currency });
  });

  app.delete("/admin/v1/currencies/:code", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const code = parseCurrencyCodeParam(c.req.param("code"));
    const ip = getClientIp(c);

    try {
      await deps.db.begin("isolation level read committed", async (tx) => {
        const [existing] = await tx<{ code: string }[]>`
          SELECT code FROM public.currencies WHERE code = ${code} FOR UPDATE
        `;
        if (!existing) {
          throw new GatewayError(404, "currency_not_found", `Currency not found: ${code}`);
        }
        const [inUse, inSettings] = await Promise.all([
          isCurrencyInUse(tx, code),
          isCurrencyReferencedBySettings(tx, code),
        ]);
        if (inUse || inSettings) {
          throw new GatewayError(
            409,
            "currency_in_use",
            `Currency ${code} is referenced and cannot be deleted`,
          );
        }
        await tx`DELETE FROM public.currencies WHERE code = ${code}`;
        await writeAuditLog(tx, {
          actorUserId: auth.user.id,
          action: "currency.delete",
          targetType: "currency",
          targetId: code,
          payload: { code },
          ip,
        });
      });
    } catch (error) {
      if (extractPgCode(error) === "23503") {
        throw new GatewayError(
          409,
          "currency_in_use",
          `Currency ${code} is referenced and cannot be deleted`,
        );
      }
      throw error;
    }

    await deps.invalidator.bumpConfigEpoch();
    return c.json({ deleted: true, code });
  });

  app.get("/admin/v1/fx-rates", requireAdmin, async (c) => {
    const query = parseQuery(c, fxRateVersionsQuerySchema);
    const rows = await deps.db.unsafe<FxRateVersionView[]>(
      `SELECT ${FX_COLUMNS}
       FROM public.fx_rate_versions
       WHERE ($1::text IS NULL OR base_currency = $1)
         AND ($2::text IS NULL OR quote_currency = $2)
         AND ($3::boolean = true OR cancelled_at IS NULL)
       ORDER BY effective_from DESC, created_at DESC, id DESC
       LIMIT $4`,
      [
        query.base_currency ?? null,
        query.quote_currency ?? null,
        query.include_cancelled,
        query.limit,
      ],
    );
    return c.json({ items: rows });
  });

  app.post("/admin/v1/fx-rates", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, createFxRateVersionInputSchema);
    const effectiveFrom = input.effective_from ?? new Date().toISOString();
    const effectiveTo = input.effective_to ?? null;
    if (effectiveTo !== null && Date.parse(effectiveFrom) >= Date.parse(effectiveTo)) {
      throw new GatewayError(
        400,
        "validation_error",
        "effective_to must be strictly later than effective_from",
      );
    }

    const id = fastUuidV7();
    try {
      validateFxRateVersion({
        id,
        base_currency: input.base_currency,
        quote_currency: input.quote_currency,
        rate: { numerator: input.rate_numerator, denominator: input.rate_denominator },
        effective_from: effectiveFrom,
        ...(effectiveTo !== null ? { effective_to: effectiveTo } : {}),
      });
    } catch (error) {
      throw new GatewayError(
        400,
        "validation_error",
        error instanceof Error ? error.message : "Invalid FX rate version",
      );
    }

    const sourceDigest = new Bun.CryptoHasher("sha256")
      .update(
        JSON.stringify({
          base_currency: input.base_currency,
          quote_currency: input.quote_currency,
          rate_numerator: input.rate_numerator,
          rate_denominator: input.rate_denominator,
          effective_from: effectiveFrom,
          effective_to: effectiveTo,
        }),
      )
      .digest("hex");

    const ip = getClientIp(c);
    let fxRate: FxRateVersionView;
    try {
      fxRate = await deps.db.begin("isolation level read committed", async (tx) => {
        const currencies = await tx<{ code: string }[]>`
          SELECT code
          FROM public.currencies
          WHERE code IN (${input.base_currency}, ${input.quote_currency})
        `;
        const existingCodes = new Set(currencies.map((row) => row.code));
        if (!existingCodes.has(input.base_currency)) {
          throw new GatewayError(
            404,
            "currency_not_found",
            `Base currency not found: ${input.base_currency}`,
          );
        }
        if (!existingCodes.has(input.quote_currency)) {
          throw new GatewayError(
            404,
            "currency_not_found",
            `Quote currency not found: ${input.quote_currency}`,
          );
        }

        const [row] = await tx.unsafe<FxRateVersionView[]>(
          `INSERT INTO public.fx_rate_versions (
             id, base_currency, quote_currency, rate_numerator, rate_denominator,
             effective_from, effective_to, source_digest
           )
           VALUES ($1::uuid, $2, $3, $4::numeric, $5::numeric, $6::timestamptz, $7::timestamptz, $8)
           RETURNING ${FX_COLUMNS}`,
          [
            id,
            input.base_currency,
            input.quote_currency,
            input.rate_numerator,
            input.rate_denominator,
            effectiveFrom,
            effectiveTo,
            sourceDigest,
          ],
        );

        const nowMs = Date.now();
        if (
          input.base_currency === "USD" &&
          input.quote_currency === "POINTS" &&
          Date.parse(effectiveFrom) <= nowMs &&
          (effectiveTo === null || Date.parse(effectiveTo) > nowMs)
        ) {
          const reduced = reduceRational(
            BigInt(input.rate_numerator),
            BigInt(input.rate_denominator),
          );
          if (
            reduced.denominator === 1n &&
            reduced.numerator >= 1n &&
            reduced.numerator <= 1_000_000_000n
          ) {
            await tx`
              INSERT INTO public.platform_settings (key, value, updated_at)
              VALUES ('points_per_usd', ${tx.json(Number(reduced.numerator))}, now())
              ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
            `;
          }
        }

        await writeAuditLog(tx, {
          actorUserId: auth.user.id,
          action: "fx_rate.create",
          targetType: "fx_rate_version",
          targetId: id,
          payload: {
            base_currency: input.base_currency,
            quote_currency: input.quote_currency,
            rate_numerator: input.rate_numerator,
            rate_denominator: input.rate_denominator,
            effective_from: effectiveFrom,
            effective_to: effectiveTo,
          },
          ip,
        });
        return row!;
      });
    } catch (error) {
      if (extractPgCode(error) === "23505") {
        throw new GatewayError(
          409,
          "fx_rate_conflict",
          "An active FX rate already exists for this pair and effective_from timestamp",
        );
      }
      throw error;
    }

    await deps.invalidator.bumpConfigEpoch();
    return c.json({ fx_rate: fxRate }, 201);
  });

  app.post("/admin/v1/fx-rates/:fxRateId/cancel", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const fxRateId = requireUuid(c.req.param("fxRateId"), "fxRateId");
    const { reason } = await parseOptionalJsonBody(c, cancelFxRateVersionInputSchema, {});
    const ip = getClientIp(c);

    const fxRate = await deps.db.begin("isolation level read committed", async (tx) => {
      const [existing] = await tx<
        { id: string; base_currency: string; quote_currency: string; cancelled_at: string | null }[]
      >`
        SELECT id, base_currency, quote_currency, cancelled_at::text
        FROM public.fx_rate_versions
        WHERE id = ${fxRateId}::uuid
        FOR UPDATE
      `;
      if (!existing) {
        throw new GatewayError(404, "fx_rate_not_found", "FX rate version not found");
      }
      if (existing.cancelled_at !== null) {
        throw new GatewayError(
          409,
          "fx_rate_already_cancelled",
          "FX rate version is already cancelled",
        );
      }
      const [updated] = await tx.unsafe<FxRateVersionView[]>(
        `UPDATE public.fx_rate_versions
         SET cancelled_at = now()
         WHERE id = $1::uuid
         RETURNING ${FX_COLUMNS}`,
        [fxRateId],
      );
      if (existing.base_currency === "USD" && existing.quote_currency === "POINTS") {
        const [latestActive] = await tx<{ rate_numerator: string; rate_denominator: string }[]>`
          SELECT rate_numerator::text, rate_denominator::text
          FROM public.fx_rate_versions
          WHERE base_currency = 'USD'
            AND quote_currency = 'POINTS'
            AND cancelled_at IS NULL
            AND effective_from <= now()
            AND (effective_to IS NULL OR effective_to > now())
          ORDER BY effective_from DESC, id DESC
          LIMIT 1
        `;
        if (latestActive) {
          const reduced = reduceRational(
            BigInt(latestActive.rate_numerator),
            BigInt(latestActive.rate_denominator),
          );
          if (
            reduced.denominator === 1n &&
            reduced.numerator >= 1n &&
            reduced.numerator <= 1_000_000_000n
          ) {
            await tx`
              INSERT INTO public.platform_settings (key, value, updated_at)
              VALUES ('points_per_usd', ${tx.json(Number(reduced.numerator))}, now())
              ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
            `;
          }
        } else {
          await tx`DELETE FROM public.platform_settings WHERE key = 'points_per_usd'`;
        }
      }
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "fx_rate.cancel",
        targetType: "fx_rate_version",
        targetId: fxRateId,
        payload: {
          base_currency: existing.base_currency,
          quote_currency: existing.quote_currency,
          ...(reason ? { reason } : {}),
        },
        ip,
      });
      return updated!;
    });

    await deps.invalidator.bumpConfigEpoch();
    return c.json({ fx_rate: fxRate });
  });
}
