import { computeSpendWindowKey } from "@gateway/billing";
import {
  apiKeySpendWindowSchema,
  atomsSchema,
  GatewayError,
  ipCidrListSchema,
  type ApiKeyView,
} from "@gateway/contracts";
import { normalizeCidrList } from "@gateway/runtime";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  buildAuditChanges,
  createSqlUpdateBuilder,
  getClientIp,
  parseJsonBody,
  parseQuery,
  requireUuid,
  TS_ISO_FMT,
  TS_ISO_US_FMT,
  writeAuditLog,
} from "../http.ts";
import { createSessionMiddleware } from "../security.ts";

const adminApiKeysQuerySchema = z
  .object({
    organization_id: z.uuid().optional(),
    include_internal: z.enum(["true", "false"]).optional(),
    q: z.string().trim().max(120).optional(),
    enabled: z.enum(["true", "false"]).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    before_created_at: z.iso.datetime({ offset: true }).optional(),
    before_id: z.uuid().optional(),
  })
  .strict()
  .refine((q) => (q.before_created_at === undefined) === (q.before_id === undefined), {
    message: "before_created_at and before_id must be provided together",
  });

const adminUpdateApiKeySchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    enabled: z.boolean().optional(),
    allowed_models: z.array(z.string().trim().min(1).max(150)).max(200).nullable().optional(),
    allowed_ip_cidrs: ipCidrListSchema.optional(),
    rpm_limit: z.number().int().min(1).max(1_000_000).nullable().optional(),
    tpm_limit: z.number().int().min(1).max(9_007_199_254_740_991).nullable().optional(),
    max_concurrency: z.number().int().min(1).max(100_000).nullable().optional(),
    spend_limit_atoms: atomsSchema.nullable().optional(),
    spend_limit_window: apiKeySpendWindowSchema.nullable().optional(),
    expires_at: z.iso.datetime({ offset: true }).nullable().optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
  })
  .strict();

type RawAdminApiKeyRow = {
  id: string;
  organization_id: string;
  organization_name: string | null;
  organization_slug: string | null;
  organization_currency: string | null;
  organization_kind: "PERSONAL" | "TEAM" | null;
  organization_is_internal: boolean | null;
  created_by_user_id: string | null;
  member_user_id: string | null;
  name: string;
  key_prefix: string;
  allowed_models: string[] | null;
  allowed_ip_cidrs: string[] | null;
  tags: string[] | null;
  rpm_limit: number | null;
  tpm_limit: string | number | null;
  max_concurrency: number | null;
  spend_limit_atoms: string | null;
  spend_limit_window: ApiKeyView["spend_limit_window"];
  current_spend_atoms?: string | null;
  total_spend_atoms?: string | null;
  current_spend_window_key?: string | null;
  enabled: boolean;
  disabled_by_admin?: boolean | null;
  disabled_by_platform_admin?: boolean | null;
  revoked_at: string | null;
  expires_at: string | null;
  last_used_at: string | null;
  created_at: string;
  cursor_created_at?: string;
};

function mapAdminApiKey(row: RawAdminApiKeyRow) {
  return {
    id: row.id,
    organization_id: row.organization_id,
    organization_name: row.organization_name,
    organization_slug: row.organization_slug,
    organization_currency: row.organization_currency,
    organization_kind: row.organization_kind,
    organization_is_internal: Boolean(row.organization_is_internal),
    created_by_user_id: row.created_by_user_id,
    member_user_id: row.member_user_id,
    name: row.name,
    key_prefix: row.key_prefix,
    allowed_models: Array.isArray(row.allowed_models) ? row.allowed_models : null,
    allowed_ip_cidrs: Array.isArray(row.allowed_ip_cidrs) ? row.allowed_ip_cidrs : [],
    tags: Array.isArray(row.tags) ? row.tags : [],
    rpm_limit: row.rpm_limit,
    tpm_limit: row.tpm_limit !== null && row.tpm_limit !== undefined ? Number(row.tpm_limit) : null,
    max_concurrency: row.max_concurrency,
    spend_limit_atoms: row.spend_limit_atoms,
    spend_limit_window: row.spend_limit_window,
    ...(row.current_spend_atoms !== undefined
      ? { current_spend_atoms: row.current_spend_atoms ?? "0" }
      : {}),
    ...(row.total_spend_atoms !== undefined
      ? { total_spend_atoms: row.total_spend_atoms ?? "0" }
      : {}),
    ...(row.current_spend_window_key !== undefined
      ? { current_spend_window_key: row.current_spend_window_key ?? null }
      : {}),
    enabled: row.enabled,
    disabled_by_admin: Boolean(row.disabled_by_admin),
    disabled_by_platform_admin: Boolean(row.disabled_by_platform_admin),
    revoked_at: row.revoked_at,
    expires_at: row.expires_at,
    last_used_at: row.last_used_at,
    created_at: row.created_at,
  };
}

export function registerAdminApiKeyRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/api-keys", requireAdmin, async (c) => {
    const query = parseQuery(c, adminApiKeysQuerySchema);
    const searchPattern = query.q ? `%${query.q.toLowerCase()}%` : null;
    const enabledFilter =
      query.enabled === "true" ? true : query.enabled === "false" ? false : null;
    const includeInternal =
      query.include_internal === "true" ||
      (query.include_internal !== "false" && query.organization_id !== undefined);

    const nowMs = Date.now();
    const dailyKey = computeSpendWindowKey("DAILY", nowMs);
    const monthlyKey = computeSpendWindowKey("MONTHLY", nowMs);

    const [rows, [countRow]] = await Promise.all([
      deps.db<RawAdminApiKeyRow[]>`
        WITH paged AS (
          SELECT
            k.id,
            k.organization_id,
            o.name AS organization_name,
            o.slug AS organization_slug,
            o.settlement_currency AS organization_currency,
            o.kind AS organization_kind,
            o.is_internal AS organization_is_internal,
            k.created_by_user_id,
            k.member_user_id,
            k.name,
            k.key_prefix,
            k.allowed_models,
            k.allowed_ip_cidrs,
            k.tags,
            k.rpm_limit,
            k.tpm_limit::text AS tpm_limit,
            k.max_concurrency,
            k.spend_limit_atoms::text AS spend_limit_atoms,
            k.spend_limit_window,
            k.enabled,
            k.disabled_by_admin,
            k.disabled_by_platform_admin,
            to_char(k.revoked_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS revoked_at,
            to_char(k.expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
            to_char(k.last_used_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS last_used_at,
            to_char(k.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
            to_char(k.created_at AT TIME ZONE 'UTC', ${TS_ISO_US_FMT}) AS cursor_created_at,
            k.created_at AS raw_created_at
          FROM public.api_keys k
          LEFT JOIN public.organizations o ON o.id = k.organization_id
          WHERE (${query.organization_id ?? null}::uuid IS NULL OR k.organization_id = ${query.organization_id ?? null}::uuid)
            AND (${includeInternal}::boolean OR coalesce(o.is_internal, false) = false)
            AND (${enabledFilter}::boolean IS NULL OR k.enabled = ${enabledFilter}::boolean)
            AND (
              ${searchPattern}::text IS NULL
              OR lower(k.name) LIKE ${searchPattern}::text
              OR lower(k.key_prefix) LIKE ${searchPattern}::text
              OR lower(coalesce(o.name, '')) LIKE ${searchPattern}::text
              OR lower(coalesce(o.slug, '')) LIKE ${searchPattern}::text
            )
            AND (
              ${query.before_created_at ?? null}::timestamptz IS NULL
              OR (k.created_at, k.id) < (${query.before_created_at ?? null}::timestamptz, ${query.before_id ?? null}::uuid)
            )
          ORDER BY k.created_at DESC, k.id DESC
          LIMIT ${query.limit + 1}
        ),
        usage_agg AS (
          SELECT
            r.api_key_id,
            GREATEST(coalesce(sum(r.customer_cost_atoms - r.refunded_atoms), 0), 0)::bigint AS total_spend_atoms
          FROM public.usage_daily_rollups r
          WHERE r.organization_id IN (SELECT DISTINCT organization_id FROM paged)
            AND r.api_key_id IN (SELECT id FROM paged)
          GROUP BY r.api_key_id
        )
        SELECT
          p.id,
          p.organization_id,
          p.organization_name,
          p.organization_slug,
          p.organization_currency,
          p.organization_kind,
          p.organization_is_internal,
          p.created_by_user_id,
          p.member_user_id,
          p.name,
          p.key_prefix,
          p.allowed_models,
          p.allowed_ip_cidrs,
          p.tags,
          p.rpm_limit,
          p.tpm_limit,
          p.max_concurrency,
          p.spend_limit_atoms,
          p.spend_limit_window,
          GREATEST(
            coalesce(bl.spent_atoms, 0),
            coalesce(u.total_spend_atoms, 0),
            coalesce(b.spent_atoms, 0)
          )::text AS total_spend_atoms,
          CASE
            WHEN p.spend_limit_window IS NOT NULL THEN coalesce(b.spent_atoms, 0)
            ELSE GREATEST(coalesce(bl.spent_atoms, 0), coalesce(u.total_spend_atoms, 0))
          END::text AS current_spend_atoms,
          CASE p.spend_limit_window
            WHEN 'DAILY' THEN ${dailyKey}::text
            WHEN 'MONTHLY' THEN ${monthlyKey}::text
            WHEN 'LIFETIME' THEN 'LIFETIME'::text
            ELSE NULL
          END AS current_spend_window_key,
          p.enabled,
          p.disabled_by_admin,
          p.disabled_by_platform_admin,
          p.revoked_at,
          p.expires_at,
          p.last_used_at,
          p.created_at,
          p.cursor_created_at
        FROM paged p
        LEFT JOIN public.api_key_spend_buckets b
          ON b.api_key_id = p.id
          AND b.window_key = CASE p.spend_limit_window
            WHEN 'DAILY' THEN ${dailyKey}::text
            WHEN 'MONTHLY' THEN ${monthlyKey}::text
            WHEN 'LIFETIME' THEN 'LIFETIME'::text
            ELSE NULL
          END
        LEFT JOIN public.api_key_spend_buckets bl
          ON bl.api_key_id = p.id
          AND bl.window_key = 'LIFETIME'
        LEFT JOIN usage_agg u ON u.api_key_id = p.id
        ORDER BY p.raw_created_at DESC, p.id DESC
      `,
      deps.db<{ total: string }[]>`
        SELECT count(*)::text AS total
        FROM public.api_keys k
        LEFT JOIN public.organizations o ON o.id = k.organization_id
        WHERE (${query.organization_id ?? null}::uuid IS NULL OR k.organization_id = ${query.organization_id ?? null}::uuid)
          AND (${includeInternal}::boolean OR coalesce(o.is_internal, false) = false)
          AND (${enabledFilter}::boolean IS NULL OR k.enabled = ${enabledFilter}::boolean)
          AND (
            ${searchPattern}::text IS NULL
            OR lower(k.name) LIKE ${searchPattern}::text
            OR lower(k.key_prefix) LIKE ${searchPattern}::text
            OR lower(coalesce(o.name, '')) LIKE ${searchPattern}::text
            OR lower(coalesce(o.slug, '')) LIKE ${searchPattern}::text
          )
      `,
    ]);
    const hasMore = rows.length > query.limit;
    const sliced = rows.slice(0, query.limit);
    const last = sliced.at(-1);
    return c.json({
      items: sliced.map(mapAdminApiKey),
      next_cursor:
        hasMore && last
          ? { before_created_at: last.cursor_created_at ?? last.created_at, before_id: last.id }
          : null,
      total: Number(countRow?.total ?? "0"),
    });
  });

  app.patch("/admin/v1/api-keys/:keyId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const keyId = requireUuid(c.req.param("keyId"), "keyId");
    const input = await parseJsonBody(c, adminUpdateApiKeySchema);
    const ip = getClientIp(c);

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const [existing] = await tx<
        {
          id: string;
          organization_id: string;
          key_hash: string;
          name: string;
          enabled: boolean;
          disabled_by_admin: boolean;
          disabled_by_platform_admin: boolean;
          revoked_at: string | null;
          allowed_models: string[] | null;
          allowed_ip_cidrs: string[] | null;
          tags: string[] | null;
          rpm_limit: number | null;
          tpm_limit: string | null;
          max_concurrency: number | null;
          spend_limit_atoms: string | null;
          spend_limit_window: ApiKeyView["spend_limit_window"];
          expires_at: string | null;
        }[]
      >`
        SELECT
          id,
          organization_id,
          key_hash,
          name,
          enabled,
          disabled_by_admin,
          disabled_by_platform_admin,
          to_char(revoked_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS revoked_at,
          allowed_models,
          allowed_ip_cidrs,
          tags,
          rpm_limit,
          tpm_limit::text,
          max_concurrency,
          spend_limit_atoms::text,
          spend_limit_window,
          to_char(expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at
        FROM public.api_keys
        WHERE id = ${keyId}::uuid
        FOR UPDATE
      `;
      if (!existing) throw new GatewayError(404, "api_key_not_found", "API key not found");
      if (input.enabled === true && existing.revoked_at !== null) {
        throw new GatewayError(409, "api_key_revoked", "Revoked API keys cannot be re-enabled");
      }

      const nextSpendAtoms =
        input.spend_limit_atoms !== undefined
          ? input.spend_limit_atoms
          : existing.spend_limit_atoms;
      const nextSpendWindow =
        input.spend_limit_window !== undefined
          ? input.spend_limit_window
          : existing.spend_limit_window;
      if (nextSpendAtoms !== null && !nextSpendWindow) {
        throw new GatewayError(
          400,
          "validation_error",
          "spend_limit_window is required when spend_limit_atoms is set",
        );
      }

      const update = createSqlUpdateBuilder();
      const normalizedCidrs =
        input.allowed_ip_cidrs !== undefined
          ? normalizeCidrList(input.allowed_ip_cidrs, 128)
          : undefined;
      if (input.name !== undefined) update.set("name", input.name);
      if (input.enabled !== undefined) {
        update
          .set("enabled", input.enabled)
          .set("disabled_by_admin", !input.enabled)
          .set("disabled_by_platform_admin", !input.enabled);
      }
      if (input.allowed_models !== undefined) {
        update.set("allowed_models", input.allowed_models, "::text[]");
      }
      if (normalizedCidrs !== undefined) {
        update.set("allowed_ip_cidrs", normalizedCidrs, "::text[]");
      }
      if (input.rpm_limit !== undefined) update.set("rpm_limit", input.rpm_limit);
      if (input.tpm_limit !== undefined) {
        update.set(
          "tpm_limit",
          input.tpm_limit !== null ? String(input.tpm_limit) : null,
          "::bigint",
        );
      }
      if (input.max_concurrency !== undefined) {
        update.set("max_concurrency", input.max_concurrency);
      }
      if (input.spend_limit_atoms !== undefined) {
        update.set("spend_limit_atoms", input.spend_limit_atoms, "::bigint");
      }
      if (input.spend_limit_window !== undefined) {
        update.set("spend_limit_window", input.spend_limit_window);
      }
      if (input.expires_at !== undefined) {
        update.set("expires_at", input.expires_at, "::timestamptz");
      }
      if (input.tags !== undefined) update.set("tags", input.tags, "::text[]");

      if (update.isEmpty()) {
        throw new GatewayError(400, "validation_error", "At least one field must be provided");
      }

      const keyIdParam = update.addParam(keyId);
      const [updated] = await tx.unsafe<RawAdminApiKeyRow[]>(
        `UPDATE public.api_keys k
         SET ${update.toSetClause()}
         WHERE k.id = ${keyIdParam}::uuid
         RETURNING
           k.id,
           k.organization_id,
           NULL::text AS organization_name,
           NULL::text AS organization_slug,
           (SELECT o.settlement_currency FROM public.organizations o WHERE o.id = k.organization_id) AS organization_currency,
           k.created_by_user_id,
           k.member_user_id,
           k.name,
           k.key_prefix,
           k.allowed_models,
           k.allowed_ip_cidrs,
           k.tags,
           k.rpm_limit,
           k.tpm_limit::text AS tpm_limit,
           k.max_concurrency,
           k.spend_limit_atoms::text,
           k.spend_limit_window,
           k.enabled,
           k.disabled_by_admin,
           k.disabled_by_platform_admin,
           to_char(k.revoked_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS revoked_at,
           to_char(k.expires_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS expires_at,
           to_char(k.last_used_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS last_used_at,
           to_char(k.created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at`,
        update.params,
      );

      const diffEntries: [string, unknown, unknown][] = [];
      if (input.name !== undefined) diffEntries.push(["name", existing.name, input.name]);
      if (input.enabled !== undefined) {
        diffEntries.push(["enabled", existing.enabled, input.enabled]);
        diffEntries.push(["disabled_by_admin", existing.disabled_by_admin, !input.enabled]);
        diffEntries.push([
          "disabled_by_platform_admin",
          Boolean(existing.disabled_by_platform_admin),
          !input.enabled,
        ]);
      }
      if (input.allowed_models !== undefined) {
        diffEntries.push(["allowed_models", existing.allowed_models, input.allowed_models]);
      }
      if (normalizedCidrs !== undefined) {
        diffEntries.push([
          "allowed_ip_cidrs",
          Array.isArray(existing.allowed_ip_cidrs) ? existing.allowed_ip_cidrs : [],
          normalizedCidrs,
        ]);
      }
      if (input.rpm_limit !== undefined) {
        diffEntries.push(["rpm_limit", existing.rpm_limit, input.rpm_limit]);
      }
      if (input.tpm_limit !== undefined) {
        diffEntries.push([
          "tpm_limit",
          existing.tpm_limit !== null ? Number(existing.tpm_limit) : null,
          input.tpm_limit,
        ]);
      }
      if (input.max_concurrency !== undefined) {
        diffEntries.push(["max_concurrency", existing.max_concurrency, input.max_concurrency]);
      }
      if (input.spend_limit_atoms !== undefined) {
        diffEntries.push([
          "spend_limit_atoms",
          existing.spend_limit_atoms,
          input.spend_limit_atoms,
        ]);
      }
      if (input.spend_limit_window !== undefined) {
        diffEntries.push([
          "spend_limit_window",
          existing.spend_limit_window,
          input.spend_limit_window,
        ]);
      }
      if (input.expires_at !== undefined) {
        diffEntries.push(["expires_at", existing.expires_at, input.expires_at]);
      }
      if (input.tags !== undefined) {
        diffEntries.push(["tags", Array.isArray(existing.tags) ? existing.tags : [], input.tags]);
      }

      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: existing.organization_id,
        action: "api_key.update",
        targetType: "api_key",
        targetId: keyId,
        payload: {
          organization_id: existing.organization_id,
          updated_fields: Object.keys(input),
          changes: buildAuditChanges(diffEntries),
        },
        ip,
      });

      return { apiKey: mapAdminApiKey(updated!), keyHash: existing.key_hash };
    });

    if (input.enabled === false) {
      await deps.invalidator.revokeApiKeyHashes([outcome.keyHash]);
    } else if (input.enabled === true) {
      await deps.invalidator.clearApiKeyTombstones([outcome.keyHash]);
    } else {
      await deps.invalidator.bumpConfigEpoch();
    }

    return c.json({ api_key: outcome.apiKey });
  });

  app.delete("/admin/v1/api-keys/:keyId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const keyId = requireUuid(c.req.param("keyId"), "keyId");
    const ip = getClientIp(c);

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const [existing] = await tx<
        { id: string; organization_id: string; key_hash: string; key_prefix: string }[]
      >`
        SELECT id, organization_id, key_hash, key_prefix
        FROM public.api_keys
        WHERE id = ${keyId}::uuid
        FOR UPDATE
      `;
      if (!existing) throw new GatewayError(404, "api_key_not_found", "API key not found");

      const [revoked] = await tx<RawAdminApiKeyRow[]>`
        UPDATE public.api_keys k
        SET
          enabled = false,
          disabled_by_admin = true,
          disabled_by_platform_admin = true,
          revoked_at = COALESCE(revoked_at, now())
        WHERE k.id = ${keyId}::uuid
        RETURNING
          k.id,
          k.organization_id,
          NULL::text AS organization_name,
          NULL::text AS organization_slug,
          (SELECT o.settlement_currency FROM public.organizations o WHERE o.id = k.organization_id) AS organization_currency,
          k.created_by_user_id,
          k.member_user_id,
          k.name,
          k.key_prefix,
          k.allowed_models,
          k.allowed_ip_cidrs,
          k.tags,
          k.rpm_limit,
          k.tpm_limit::text AS tpm_limit,
          k.max_concurrency,
          k.spend_limit_atoms::text,
          k.spend_limit_window,
          k.enabled,
          k.disabled_by_admin,
          k.disabled_by_platform_admin,
          to_char(k.revoked_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS revoked_at,
          to_char(k.expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
          to_char(k.last_used_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS last_used_at,
          to_char(k.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      `;

      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: existing.organization_id,
        action: "api_key.revoke",
        targetType: "api_key",
        targetId: keyId,
        payload: {
          organization_id: existing.organization_id,
          key_prefix: existing.key_prefix,
        },
        ip,
      });

      return { apiKey: mapAdminApiKey(revoked!), keyHash: existing.key_hash };
    });

    await deps.invalidator.revokeApiKeyHashes([outcome.keyHash]);
    return c.json({ revoked: true, api_key: outcome.apiKey });
  });
}
