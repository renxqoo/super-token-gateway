import { switchOrganizationCurrency } from "@gateway/billing";
import {
  GatewayError,
  updateOrganizationInputSchema,
  userRoleSchema,
  type AuthUserView,
  type OrganizationView,
} from "@gateway/contracts";
import type { UserRole } from "@gateway/db";
import {
  DEFAULT_CURRENCY_DECIMALS,
  type CurrencyDecimalsMap,
  type SettlementCurrency,
} from "@gateway/kernel";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  getClientIp,
  parseJsonBody,
  parseJsonField,
  parsePlatformSettingValue,
  parseQuery,
  requireUuid,
  TS_ISO_FMT,
  TS_ISO_US_FMT,
  writeAuditLog,
} from "../http.ts";
import { convertSignedAtomsByActiveFx, type ActiveFxRow } from "../pricing-compiler.ts";
import { createSessionMiddleware } from "../security.ts";

const updateAdminUserSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    role: userRoleSchema.optional(),
    disabled: z.boolean().optional(),
  })
  .strict();

const adminUsersQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    email: z.string().trim().max(254).optional(),
    before_created_at: z.iso.datetime({ offset: true }).optional(),
    before_id: z.uuid().optional(),
  })
  .strict()
  .refine((q) => (q.before_created_at === undefined) === (q.before_id === undefined), {
    message: "before_created_at and before_id must be provided together",
  });

const adminOrgsQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    q: z.string().trim().max(120).optional(),
    before_created_at: z.iso.datetime({ offset: true }).optional(),
    before_id: z.uuid().optional(),
  })
  .strict()
  .refine((q) => (q.before_created_at === undefined) === (q.before_id === undefined), {
    message: "before_created_at and before_id must be provided together",
  });

const dashboardQuerySchema = z
  .object({
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
  })
  .strict()
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    path: ["to"],
    message: "to date must be on or after from date",
  });

const auditLogsQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    action: z.string().trim().max(128).optional(),
    target_type: z.string().trim().max(64).optional(),
    actor_user_id: z.uuid().optional(),
    organization_id: z.uuid().optional(),
    before_created_at: z.iso.datetime({ offset: true }).optional(),
    before_id: z.uuid().optional(),
  })
  .strict()
  .refine((q) => (q.before_created_at === undefined) === (q.before_id === undefined), {
    message: "before_created_at and before_id must be provided together",
  });

type CurrencyRollupAggRow = {
  customer_currency: SettlementCurrency;
  request_count: string;
  error_count: string;
  customer_cost_atoms: string;
  refunded_atoms: string;
  supplier_cost_usd_atoms: string;
  subsidy_atoms: string;
};

type AdminOrgRow = OrganizationView & {
  cash_atoms: string;
  balance_version: string;
  frozen_debt: boolean;
  member_count: number;
  active_allocation_count: number;
  total_allocated_atoms: string;
};

type AuditLogRow = {
  id: string;
  actor_user_id: string | null;
  organization_id: string | null;
  action: string;
  target_type: string;
  target_id: string;
  payload: Record<string, unknown> | string;
  ip: string | null;
  created_at: string;
};

function defaultDateWindow(): { from: string; to: string } {
  const now = new Date();
  return {
    from: new Date(now.getTime() - 30 * 86_400_000).toISOString().slice(0, 10),
    to: now.toISOString().slice(0, 10),
  };
}

function parsePositiveBigInt(raw: unknown, fallback: bigint): bigint {
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) return BigInt(raw);
  if (typeof raw === "string" && /^[1-9][0-9]*$/.test(raw.trim())) return BigInt(raw.trim());
  return fallback;
}

export function registerAdminOpsRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/users", requireAdmin, async (c) => {
    const query = parseQuery(c, adminUsersQuerySchema);
    const emailPattern = query.email ? `%${query.email.toLowerCase()}%` : null;
    const [rows, [countRow]] = await Promise.all([
      deps.db<(AuthUserView & { cursor_created_at: string })[]>`
        SELECT
          u.id,
          u.email,
          u.email_verified,
          u.name,
          u.avatar_url,
          u.role,
          u.disabled,
          to_char(u.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
          to_char(u.created_at AT TIME ZONE 'UTC', ${TS_ISO_US_FMT}) AS cursor_created_at
        FROM public.users u
        WHERE (${emailPattern}::text IS NULL OR u.email LIKE ${emailPattern}::text)
          AND (
            ${query.before_created_at ?? null}::timestamptz IS NULL
            OR (u.created_at, u.id) < (${query.before_created_at ?? null}::timestamptz, ${query.before_id ?? null}::uuid)
          )
        ORDER BY u.created_at DESC, u.id DESC
        LIMIT ${query.limit + 1}
      `,
      deps.db<{ total: string }[]>`
        SELECT count(*)::text AS total
        FROM public.users
        WHERE (${emailPattern}::text IS NULL OR email LIKE ${emailPattern}::text)
      `,
    ]);
    const hasMore = rows.length > query.limit;
    const sliced = rows.slice(0, query.limit);
    const items: AuthUserView[] = sliced.map((row) => ({
      id: row.id,
      email: row.email,
      email_verified: row.email_verified,
      name: row.name,
      avatar_url: row.avatar_url,
      role: row.role,
      disabled: row.disabled,
      created_at: row.created_at,
    }));
    const last = sliced.at(-1);
    return c.json({
      items,
      next_cursor:
        hasMore && last ? { before_created_at: last.cursor_created_at, before_id: last.id } : null,
      total: Number(countRow?.total ?? "0"),
    });
  });

  app.patch("/admin/v1/users/:userId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const userId = requireUuid(c.req.param("userId"), "userId");
    const input = await parseJsonBody(c, updateAdminUserSchema);
    if (userId === auth.user.id && (input.disabled === true || input.role === "USER")) {
      throw new GatewayError(
        409,
        "cannot_modify_self",
        "Cannot disable or demote your own admin account",
      );
    }

    const sets: string[] = [];
    const params: unknown[] = [];
    const push = (col: string, val: unknown) => {
      params.push(val);
      sets.push(`${col} = $${params.length}`);
    };
    if (input.name !== undefined) push("name", input.name);
    if (input.role !== undefined) push("role", input.role);
    if (input.disabled !== undefined) push("disabled", input.disabled);
    if (sets.length === 0) {
      throw new GatewayError(400, "validation_error", "At least one field must be provided");
    }

    const ip = getClientIp(c);
    const result = await deps.db.begin("isolation level read committed", async (tx) => {
      const lockedUsers = await tx<
        { id: string; name: string; role: UserRole; disabled: boolean }[]
      >`
        SELECT id, name, role, disabled
        FROM public.users
        WHERE id = ${userId}::uuid OR (role = 'SUPER_ADMIN' AND disabled = false)
        ORDER BY id ASC
        FOR UPDATE
      `;
      const target = lockedUsers.find((u) => u.id === userId);
      if (!target) throw new GatewayError(404, "user_not_found", "User not found");

      const nextRole = input.role ?? target.role;
      const nextDisabled = input.disabled ?? target.disabled;
      if (
        target.role === "SUPER_ADMIN" &&
        !target.disabled &&
        (nextDisabled === true || nextRole !== "SUPER_ADMIN")
      ) {
        const otherActiveSuperAdmins = lockedUsers.filter(
          (u) => u.id !== userId && u.role === "SUPER_ADMIN" && !u.disabled,
        ).length;
        if (otherActiveSuperAdmins < 1) {
          throw new GatewayError(
            409,
            "last_super_admin",
            "Cannot demote or disable the last active SUPER_ADMIN",
          );
        }
      }

      params.push(userId);
      const [row] = await tx.unsafe<AuthUserView[]>(
        `UPDATE public.users
         SET ${sets.join(", ")}
         WHERE id = $${params.length}::uuid
         RETURNING
           id, email, email_verified, name, avatar_url, role, disabled,
           to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at`,
        params,
      );
      if (!row) throw new GatewayError(404, "user_not_found", "User not found");

      const revokedHashes: string[] = [];
      if (input.disabled === true) {
        await tx`DELETE FROM public.sessions WHERE user_id = ${userId}::uuid`;
        const keys = await tx<{ key_hash: string }[]>`
          UPDATE public.api_keys
          SET enabled = false, revoked_at = COALESCE(revoked_at, now())
          WHERE created_by_user_id = ${userId}::uuid
            OR organization_id IN (
              SELECT o.id
              FROM public.organizations o
              JOIN public.org_members m ON m.organization_id = o.id
              WHERE m.user_id = ${userId}::uuid
                AND o.kind = 'PERSONAL'
                AND m.role = 'OWNER'
            )
          RETURNING key_hash
        `;
        for (const k of keys) revokedHashes.push(k.key_hash);
      }

      const changes: Record<string, { before: unknown; after: unknown }> = {};
      if (input.name !== undefined && input.name !== target.name) {
        changes.name = { before: target.name, after: input.name };
      }
      if (input.role !== undefined && input.role !== target.role) {
        changes.role = { before: target.role, after: input.role };
      }
      if (input.disabled !== undefined && input.disabled !== target.disabled) {
        changes.disabled = { before: target.disabled, after: input.disabled };
      }

      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "user.update",
        targetType: "user",
        targetId: userId,
        payload: {
          updated_fields: Object.keys(input),
          changes,
          revoked_api_keys: revokedHashes.length,
        },
        ip,
      });
      return { user: row, revokedHashes };
    });

    if (result.revokedHashes.length > 0) {
      await deps.invalidator.revokeApiKeyHashes(result.revokedHashes);
    }
    return c.json({ user: result.user });
  });

  app.get("/admin/v1/orgs", requireAdmin, async (c) => {
    const query = parseQuery(c, adminOrgsQuerySchema);
    const searchPattern = query.q ? `%${query.q}%` : null;
    const [rows, [countRow]] = await Promise.all([
      deps.db<
        (Omit<AdminOrgRow, "member_count" | "active_allocation_count"> & {
          member_count: string;
          active_allocation_count: string;
          cursor_created_at: string;
        })[]
      >`
        SELECT
          o.id,
          o.name,
          o.slug,
          o.kind,
          o.settlement_currency,
          o.customer_group_id,
          o.referral_code,
          o.referred_by_org_id,
          o.min_balance_atoms::text,
          o.max_concurrency,
          o.disabled,
          to_char(o.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
          to_char(o.created_at AT TIME ZONE 'UTC', ${TS_ISO_US_FMT}) AS cursor_created_at,
          w.cash_atoms::text,
          w.balance_version::text,
          w.frozen_debt,
          coalesce((SELECT count(*)::bigint FROM public.org_members m WHERE m.organization_id = o.id), 0)::text AS member_count,
          coalesce((SELECT count(*)::bigint FROM public.enterprise_member_allocations a WHERE a.organization_id = o.id AND a.revoked_at IS NULL AND (a.expires_at IS NULL OR a.expires_at > now())), 0)::text AS active_allocation_count,
          coalesce((SELECT sum(a.allocated_atoms)::bigint FROM public.enterprise_member_allocations a WHERE a.organization_id = o.id AND a.revoked_at IS NULL AND (a.expires_at IS NULL OR a.expires_at > now())), 0)::text AS total_allocated_atoms
        FROM public.organizations o
        JOIN public.wallets w ON w.organization_id = o.id
        WHERE (
          ${searchPattern}::text IS NULL
          OR o.name ILIKE ${searchPattern}::text
          OR o.slug ILIKE ${searchPattern}::text
        )
          AND (
            ${query.before_created_at ?? null}::timestamptz IS NULL
            OR (o.created_at, o.id) < (${query.before_created_at ?? null}::timestamptz, ${query.before_id ?? null}::uuid)
          )
        ORDER BY o.created_at DESC, o.id DESC
        LIMIT ${query.limit + 1}
      `,
      deps.db<{ total: string }[]>`
        SELECT count(*)::text AS total
        FROM public.organizations o
        JOIN public.wallets w ON w.organization_id = o.id
        WHERE (
          ${searchPattern}::text IS NULL
          OR o.name ILIKE ${searchPattern}::text
          OR o.slug ILIKE ${searchPattern}::text
        )
      `,
    ]);
    const hasMore = rows.length > query.limit;
    const sliced = rows.slice(0, query.limit);
    const last = sliced.at(-1);
    return c.json({
      items: sliced.map((r) => ({
        id: r.id,
        name: r.name,
        slug: r.slug,
        kind: r.kind,
        settlement_currency: r.settlement_currency,
        customer_group_id: r.customer_group_id,
        referral_code: r.referral_code,
        referred_by_org_id: r.referred_by_org_id,
        min_balance_atoms: r.min_balance_atoms,
        max_concurrency: r.max_concurrency,
        disabled: r.disabled,
        created_at: r.created_at,
        cash_atoms: r.cash_atoms,
        balance_version: r.balance_version,
        frozen_debt: r.frozen_debt,
        member_count: Number(r.member_count),
        active_allocation_count: Number(r.active_allocation_count),
        total_allocated_atoms: r.total_allocated_atoms,
      })),
      next_cursor:
        hasMore && last ? { before_created_at: last.cursor_created_at, before_id: last.id } : null,
      total: Number(countRow?.total ?? "0"),
    });
  });

  app.patch("/admin/v1/orgs/:orgId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const input = await parseJsonBody(c, updateOrganizationInputSchema);

    const sets: string[] = [];
    const params: unknown[] = [];
    const push = (col: string, val: unknown, cast = "") => {
      params.push(val);
      sets.push(`${col} = $${params.length}${cast}`);
    };
    if (input.name !== undefined) push("name", input.name);
    if (input.customer_group_id !== undefined) push("customer_group_id", input.customer_group_id);
    if (input.min_balance_atoms !== undefined) {
      push("min_balance_atoms", input.min_balance_atoms, "::bigint");
    }
    if (input.max_concurrency !== undefined) push("max_concurrency", input.max_concurrency);
    if (input.disabled !== undefined) push("disabled", input.disabled);
    if (sets.length === 0 && input.settlement_currency === undefined) {
      throw new GatewayError(400, "validation_error", "At least one field must be provided");
    }

    const [orgExists] = await deps.db<{ id: string }[]>`
      SELECT id FROM public.organizations WHERE id = ${orgId}::uuid
    `;
    if (!orgExists) throw new GatewayError(404, "organization_not_found", "Organization not found");

    if (input.settlement_currency !== undefined) {
      await switchOrganizationCurrency(deps.db, deps.quotaGuard, {
        organizationId: orgId,
        newCurrency: input.settlement_currency,
      });
    }

    const ip = getClientIp(c);
    const organization = await deps.db.begin("isolation level read committed", async (tx) => {
      let row: OrganizationView | undefined;
      if (sets.length > 0) {
        params.push(orgId);
        const [updated] = await tx.unsafe<OrganizationView[]>(
          `UPDATE public.organizations
           SET ${sets.join(", ")}
           WHERE id = $${params.length}::uuid
           RETURNING
             id, name, slug, kind, settlement_currency, customer_group_id,
             referral_code, referred_by_org_id,
             min_balance_atoms::text, max_concurrency, disabled,
             to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at`,
          params,
        );
        row = updated;
      } else {
        const [fetched] = await tx.unsafe<OrganizationView[]>(
          `SELECT
             id, name, slug, kind, settlement_currency, customer_group_id,
             referral_code, referred_by_org_id,
             min_balance_atoms::text, max_concurrency, disabled,
             to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at
           FROM public.organizations
           WHERE id = $1::uuid`,
          [orgId],
        );
        row = fetched;
      }
      if (!row) throw new GatewayError(404, "organization_not_found", "Organization not found");
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: orgId,
        action: "organization.update",
        targetType: "organization",
        targetId: orgId,
        payload: {
          updated_fields: Object.keys(input),
          ...(input.settlement_currency !== undefined
            ? { settlement_currency: input.settlement_currency }
            : {}),
        },
        ip,
      });
      return row;
    });

    await deps.invalidator.bumpConfigEpoch();
    return c.json({ organization });
  });

  app.get("/admin/v1/dashboard/overview", requireAdmin, async (c) => {
    const query = parseQuery(c, dashboardQuerySchema);
    const defaults = defaultDateWindow();
    const from = query.from ?? defaults.from;
    const to = query.to ?? defaults.to;

    const [
      rollupRows,
      currencyRows,
      activeFxRows,
      [orgStats],
      [channelStats],
      [keyStats],
      settingRows,
    ] = await Promise.all([
      deps.db<CurrencyRollupAggRow[]>`
        SELECT
          customer_currency,
          coalesce(sum(request_count), 0)::text AS request_count,
          coalesce(sum(error_count), 0)::text AS error_count,
          coalesce(sum(customer_cost_atoms), 0)::text AS customer_cost_atoms,
          coalesce(sum(refunded_atoms), 0)::text AS refunded_atoms,
          coalesce(sum(supplier_cost_usd_atoms), 0)::text AS supplier_cost_usd_atoms,
          coalesce(sum(subsidy_atoms), 0)::text AS subsidy_atoms
        FROM public.usage_daily_rollups
        WHERE day >= ${from}::date AND day <= ${to}::date
        GROUP BY customer_currency
      `,
      deps.db<{ code: string; decimals: number }[]>`
        SELECT code, decimals FROM public.currencies ORDER BY code ASC
      `,
      deps.db<ActiveFxRow[]>`
        SELECT
          id, base_currency, quote_currency,
          rate_numerator::text, rate_denominator::text,
          to_char(effective_from AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS effective_from,
          to_char(effective_to AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS effective_to
        FROM public.fx_rate_versions
        WHERE cancelled_at IS NULL
          AND effective_from <= now()
          AND (effective_to IS NULL OR effective_to > now())
        ORDER BY effective_from DESC, id ASC
      `,
      deps.db<
        {
          total_orgs: string;
          active_orgs: string;
          disabled_orgs: string;
          frozen_debt_orgs: string;
        }[]
      >`
        SELECT
          count(*)::text AS total_orgs,
          count(*) FILTER (WHERE NOT o.disabled)::text AS active_orgs,
          count(*) FILTER (WHERE o.disabled)::text AS disabled_orgs,
          count(*) FILTER (WHERE w.frozen_debt)::text AS frozen_debt_orgs
        FROM public.organizations o
        JOIN public.wallets w ON w.organization_id = o.id
      `,
      deps.db<
        { total_channels: string; enabled_channels: string; auto_disabled_channels: string }[]
      >`
        SELECT
          count(*)::text AS total_channels,
          count(*) FILTER (WHERE enabled)::text AS enabled_channels,
          count(*) FILTER (WHERE auto_disabled_reason IS NOT NULL)::text AS auto_disabled_channels
        FROM public.channels
      `,
      deps.db<
        {
          total_keys: string;
          healthy_keys: string;
          cooling_down_keys: string;
          disabled_keys: string;
        }[]
      >`
        SELECT
          count(*)::text AS total_keys,
          count(*) FILTER (WHERE enabled AND (cooldown_until IS NULL OR cooldown_until <= now()))::text AS healthy_keys,
          count(*) FILTER (WHERE enabled AND cooldown_until IS NOT NULL AND cooldown_until > now())::text AS cooling_down_keys,
          count(*) FILTER (WHERE NOT enabled)::text AS disabled_keys
        FROM public.channel_keys
      `,
      deps.db<{ key: string; value: unknown }[]>`
        SELECT key, value
        FROM public.platform_settings
        WHERE key IN ('points_per_usd', 'reporting_base_currency')
      `,
    ]);

    const settingsMap = new Map(
      settingRows.map((row) => [row.key, parsePlatformSettingValue(row.value)]),
    );
    const pointsPerUsd = parsePositiveBigInt(settingsMap.get("points_per_usd"), 1000n);
    const currencyDecimalsMutable: Record<string, number> = { ...DEFAULT_CURRENCY_DECIMALS };
    for (const row of currencyRows) {
      currencyDecimalsMutable[row.code] = Number(row.decimals);
    }
    const currencyDecimals: CurrencyDecimalsMap = currencyDecimalsMutable;

    const rawBase = settingsMap.get("reporting_base_currency");
    const reportingBaseCurrency =
      typeof rawBase === "string" && Object.hasOwn(currencyDecimals, rawBase.trim().toUpperCase())
        ? rawBase.trim().toUpperCase()
        : "USD";

    const byCurrency: Record<
      string,
      {
        request_count: string;
        error_count: string;
        customer_revenue_atoms: string;
        refunded_atoms: string;
        net_revenue_atoms: string;
        supplier_cost_usd_atoms: string;
        subsidy_atoms: string;
      }
    > = {};
    for (const cur of currencyRows) {
      byCurrency[cur.code] = {
        request_count: "0",
        error_count: "0",
        customer_revenue_atoms: "0",
        refunded_atoms: "0",
        net_revenue_atoms: "0",
        supplier_cost_usd_atoms: "0",
        subsidy_atoms: "0",
      };
    }

    let totalSupplierUsd = 0n;
    let totalRevenueUsdAtoms = 0n;
    let totalSubsidyUsdAtoms = 0n;
    let reportingNetRevenueAtoms = 0n;
    let reportingSubsidyAtoms = 0n;
    const unconvertedCurrencies: string[] = [];

    for (const row of rollupRows) {
      const gross = BigInt(row.customer_cost_atoms);
      const refunded = BigInt(row.refunded_atoms);
      const net = gross - refunded;
      const supplierUsd = BigInt(row.supplier_cost_usd_atoms);
      const subsidy = BigInt(row.subsidy_atoms);
      totalSupplierUsd += supplierUsd;

      byCurrency[row.customer_currency] = {
        request_count: row.request_count,
        error_count: row.error_count,
        customer_revenue_atoms: gross.toString(),
        refunded_atoms: refunded.toString(),
        net_revenue_atoms: net.toString(),
        supplier_cost_usd_atoms: supplierUsd.toString(),
        subsidy_atoms: subsidy.toString(),
      };

      const netInUsd = convertSignedAtomsByActiveFx({
        atoms: net,
        fromCurrency: row.customer_currency,
        toCurrency: "USD",
        activeFxRows,
        currencyDecimals,
        pointsPerUsdFallback: pointsPerUsd,
      });
      if (netInUsd !== null) totalRevenueUsdAtoms += netInUsd;

      const subsidyInUsd = convertSignedAtomsByActiveFx({
        atoms: subsidy,
        fromCurrency: row.customer_currency,
        toCurrency: "USD",
        activeFxRows,
        currencyDecimals,
        pointsPerUsdFallback: pointsPerUsd,
      });
      if (subsidyInUsd !== null) totalSubsidyUsdAtoms += subsidyInUsd;

      const netInReporting = convertSignedAtomsByActiveFx({
        atoms: net,
        fromCurrency: row.customer_currency,
        toCurrency: reportingBaseCurrency,
        activeFxRows,
        currencyDecimals,
        pointsPerUsdFallback: pointsPerUsd,
      });
      if (netInReporting !== null) {
        reportingNetRevenueAtoms += netInReporting;
      } else if (net !== 0n) {
        unconvertedCurrencies.push(row.customer_currency);
      }

      const subsidyInReporting = convertSignedAtomsByActiveFx({
        atoms: subsidy,
        fromCurrency: row.customer_currency,
        toCurrency: reportingBaseCurrency,
        activeFxRows,
        currencyDecimals,
        pointsPerUsdFallback: pointsPerUsd,
      });
      if (subsidyInReporting !== null) {
        reportingSubsidyAtoms += subsidyInReporting;
      }
    }

    const reportingSupplierCostAtoms =
      convertSignedAtomsByActiveFx({
        atoms: totalSupplierUsd,
        fromCurrency: "USD",
        toCurrency: reportingBaseCurrency,
        activeFxRows,
        currencyDecimals,
        pointsPerUsdFallback: pointsPerUsd,
      }) ?? 0n;
    const grossMarginUsdAtoms = totalRevenueUsdAtoms - totalSupplierUsd;

    return c.json({
      from,
      to,
      reporting_base_currency: reportingBaseCurrency,
      revenue_by_currency: byCurrency,
      reporting_summary: {
        currency: reportingBaseCurrency,
        net_customer_revenue_atoms: reportingNetRevenueAtoms.toString(),
        supplier_cost_atoms: reportingSupplierCostAtoms.toString(),
        gross_margin_atoms: (reportingNetRevenueAtoms - reportingSupplierCostAtoms).toString(),
        subsidy_atoms: reportingSubsidyAtoms.toString(),
        unconverted_currencies: unconvertedCurrencies,
      },
      usd_summary: {
        points_per_usd: pointsPerUsd.toString(),
        net_customer_revenue_usd_atoms: totalRevenueUsdAtoms.toString(),
        supplier_cost_usd_atoms: totalSupplierUsd.toString(),
        gross_margin_usd_atoms: grossMarginUsdAtoms.toString(),
        subsidy_usd_atoms: totalSubsidyUsdAtoms.toString(),
      },
      organizations: {
        total: Number(orgStats?.total_orgs ?? "0"),
        active: Number(orgStats?.active_orgs ?? "0"),
        disabled: Number(orgStats?.disabled_orgs ?? "0"),
        frozen_debt: Number(orgStats?.frozen_debt_orgs ?? "0"),
      },
      channel_health: {
        channels_total: Number(channelStats?.total_channels ?? "0"),
        channels_enabled: Number(channelStats?.enabled_channels ?? "0"),
        channels_auto_disabled: Number(channelStats?.auto_disabled_channels ?? "0"),
        keys_total: Number(keyStats?.total_keys ?? "0"),
        keys_healthy: Number(keyStats?.healthy_keys ?? "0"),
        keys_cooling_down: Number(keyStats?.cooling_down_keys ?? "0"),
        keys_disabled: Number(keyStats?.disabled_keys ?? "0"),
      },
    });
  });

  app.get("/admin/v1/audit-logs", requireAdmin, async (c) => {
    const query = parseQuery(c, auditLogsQuerySchema);
    const rows = await deps.db<(AuditLogRow & { cursor_created_at: string })[]>`
      SELECT
        l.id,
        l.actor_user_id,
        l.organization_id,
        l.action,
        l.target_type,
        l.target_id,
        l.payload,
        l.ip,
        to_char(l.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
        to_char(l.created_at AT TIME ZONE 'UTC', ${TS_ISO_US_FMT}) AS cursor_created_at
      FROM public.admin_audit_logs l
      WHERE (${query.action ?? null}::text IS NULL OR l.action = ${query.action ?? null}::text)
        AND (${query.target_type ?? null}::text IS NULL OR l.target_type = ${query.target_type ?? null}::text)
        AND (${query.actor_user_id ?? null}::uuid IS NULL OR l.actor_user_id = ${query.actor_user_id ?? null}::uuid)
        AND (${query.organization_id ?? null}::uuid IS NULL OR l.organization_id = ${query.organization_id ?? null}::uuid)
        AND (
          ${query.before_created_at ?? null}::timestamptz IS NULL
          OR (l.created_at, l.id) < (${query.before_created_at ?? null}::timestamptz, ${query.before_id ?? null}::uuid)
        )
      ORDER BY l.created_at DESC, l.id DESC
      LIMIT ${query.limit + 1}
    `;
    const hasMore = rows.length > query.limit;
    const sliced = rows.slice(0, query.limit);
    const items = sliced.map(({ cursor_created_at: _cursorCreatedAt, ...row }) => ({
      ...row,
      payload: parseJsonField<Record<string, unknown>>(row.payload, {}),
    }));
    const last = sliced.at(-1);
    return c.json({
      items,
      next_cursor:
        hasMore && last ? { before_created_at: last.cursor_created_at, before_id: last.id } : null,
    });
  });
}
