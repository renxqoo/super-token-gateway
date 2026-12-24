import {
  GatewayError,
  rateLimitOverridesQuerySchema,
  unlockOrgIpAllowlistInputSchema,
  upsertKeyModelLimitInputSchema,
  upsertRateLimitOverrideInputSchema,
  type OrganizationView,
  type RateLimitOverrideView,
} from "@gateway/contracts";
import { inCidrs } from "@gateway/runtime";
import type { SQL } from "bun";
import type { Hono, MiddlewareHandler } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  errorJson,
  getClientIp,
  parseJsonBody,
  parseOptionalJsonBody,
  parsePlatformSettingValue,
  parseQuery,
  requireUuid,
  TS_ISO_FMT,
  writeAuditLog,
} from "../http.ts";
import { createSessionMiddleware, resolveSessionFromRequest } from "../security.ts";
import { requireOrgMember } from "./client-orgs.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type RawOverrideRow = {
  id: string;
  scope_type: "ORG" | "API_KEY";
  scope_id: string;
  organization_id: string;
  api_key_id: string | null;
  model_id: string;
  model_public_id?: string | null;
  organization_name?: string | null;
  api_key_name?: string | null;
  api_key_prefix?: string | null;
  rpm_limit: number | null;
  tpm_limit: string | number | null;
  max_concurrency: number | null;
  created_at: string;
  updated_at: string;
};

function mapOverrideRow(row: RawOverrideRow): RateLimitOverrideView & {
  organization_name?: string | null;
  api_key_name?: string | null;
  api_key_prefix?: string | null;
} {
  return {
    id: row.id,
    scope_type: row.scope_type,
    scope_id: row.scope_id,
    organization_id: row.organization_id,
    api_key_id: row.api_key_id,
    model_id: row.model_id,
    ...(row.model_public_id ? { model_public_id: row.model_public_id } : {}),
    ...(row.organization_name !== undefined ? { organization_name: row.organization_name } : {}),
    ...(row.api_key_name !== undefined ? { api_key_name: row.api_key_name } : {}),
    ...(row.api_key_prefix !== undefined ? { api_key_prefix: row.api_key_prefix } : {}),
    rpm_limit: row.rpm_limit,
    tpm_limit: row.tpm_limit !== null && row.tpm_limit !== undefined ? Number(row.tpm_limit) : null,
    max_concurrency: row.max_concurrency,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function parseNullablePositiveInt(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0) return raw;
  if (typeof raw === "string" && /^[1-9][0-9]*$/.test(raw.trim())) {
    const num = Number(raw.trim());
    return Number.isSafeInteger(num) && num > 0 ? num : null;
  }
  return null;
}

export async function loadDefaultOrgRateLimits(sql: SQL): Promise<{
  readonly defaultOrgRpm: number | null;
  readonly defaultOrgTpm: number | null;
}> {
  const rows = await sql<{ key: string; value: unknown }[]>`
    SELECT key, value
    FROM public.platform_settings
    WHERE key IN ('default_org_rpm', 'default_org_tpm')
  `;
  const byKey = new Map(rows.map((r) => [r.key, parsePlatformSettingValue(r.value)]));
  return {
    defaultOrgRpm: parseNullablePositiveInt(byKey.get("default_org_rpm")),
    defaultOrgTpm: parseNullablePositiveInt(byKey.get("default_org_tpm")),
  };
}

export function computeEffectiveOrgLimit(
  orgLimit: number | null | undefined,
  globalDefault: number | null,
): number | null {
  if (orgLimit === 0) return 0;
  if (orgLimit !== null && orgLimit !== undefined) return orgLimit;
  return globalDefault;
}

export function createOrgIpAllowlistMiddleware(deps: ConsoleDeps): MiddlewareHandler<ConsoleEnv> {
  return async (c, next) => {
    const rawOrgId = c.req.param("orgId")?.trim() ?? "";
    if (!UUID_RE.test(rawOrgId)) {
      await next();
      return;
    }
    const resolved = await resolveSessionFromRequest({
      db: deps.db,
      config: deps.config,
      audience: "client",
      cookieHeader: c.req.header("cookie"),
    });
    if (!resolved.ok) {
      return errorJson(c, resolved.status, resolved.code, resolved.message);
    }
    c.set("auth", resolved.auth);
    const [row] = await deps.db<
      { allowed_ip_cidrs: string[] | null; enforce_ip_allowlist_on_console: boolean }[]
    >`
      SELECT o.allowed_ip_cidrs, o.enforce_ip_allowlist_on_console
      FROM public.organizations o
      JOIN public.org_members m
        ON m.organization_id = o.id
        AND m.user_id = ${resolved.auth.user.id}::uuid
        AND m.suspended = false
      WHERE o.id = ${rawOrgId}::uuid
      LIMIT 1
    `;
    const cidrs = Array.isArray(row?.allowed_ip_cidrs) ? row.allowed_ip_cidrs : [];
    if (row?.enforce_ip_allowlist_on_console && cidrs.length > 0) {
      const clientIp = getClientIp(c);
      if (!clientIp || !inCidrs(clientIp, cidrs)) {
        return errorJson(
          c,
          403,
          "org_ip_not_allowed",
          "Client IP is not permitted by organization console IP allowlist",
          { client_ip: clientIp, organization_id: rawOrgId },
        );
      }
    }
    await next();
  };
}

export function registerAdminRiskControlRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.post("/admin/v1/orgs/:orgId/ip-allowlist/unlock", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const input = await parseOptionalJsonBody(c, unlockOrgIpAllowlistInputSchema, {});
    const ip = getClientIp(c);

    const organization = await deps.db.begin("isolation level read committed", async (tx) => {
      const [existing] = await tx<
        {
          id: string;
          allowed_ip_cidrs: string[] | null;
          enforce_ip_allowlist_on_console: boolean;
        }[]
      >`
        SELECT id, allowed_ip_cidrs, enforce_ip_allowlist_on_console
        FROM public.organizations
        WHERE id = ${orgId}::uuid
        FOR UPDATE
      `;
      if (!existing)
        throw new GatewayError(404, "organization_not_found", "Organization not found");

      const [updated] = input.clear_cidrs
        ? await tx<(Omit<OrganizationView, "tpm_limit"> & { tpm_limit: string | null })[]>`
            UPDATE public.organizations
            SET enforce_ip_allowlist_on_console = false, allowed_ip_cidrs = '{}'::text[]
            WHERE id = ${orgId}::uuid
            RETURNING
              id, name, slug, kind, settlement_currency, customer_group_id,
              referral_code, referred_by_org_id,
              min_balance_atoms::text, max_concurrency,
              allowed_ip_cidrs, enforce_ip_allowlist_on_console, allow_member_key_creation,
              rpm_limit, tpm_limit::text, disabled,
              to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
          `
        : await tx<(Omit<OrganizationView, "tpm_limit"> & { tpm_limit: string | null })[]>`
            UPDATE public.organizations
            SET enforce_ip_allowlist_on_console = false
            WHERE id = ${orgId}::uuid
            RETURNING
              id, name, slug, kind, settlement_currency, customer_group_id,
              referral_code, referred_by_org_id,
              min_balance_atoms::text, max_concurrency,
              allowed_ip_cidrs, enforce_ip_allowlist_on_console, allow_member_key_creation,
              rpm_limit, tpm_limit::text, disabled,
              to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
          `;

      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: orgId,
        action: "org.ip_allowlist.unlock",
        targetType: "organization",
        targetId: orgId,
        payload: {
          clear_cidrs: input.clear_cidrs,
          reason: input.reason ?? null,
          previous_enforce_on_console: existing.enforce_ip_allowlist_on_console,
          previous_cidrs_count: Array.isArray(existing.allowed_ip_cidrs)
            ? existing.allowed_ip_cidrs.length
            : 0,
        },
        ip,
      });

      const row = updated!;
      return {
        ...row,
        allowed_ip_cidrs: Array.isArray(row.allowed_ip_cidrs) ? row.allowed_ip_cidrs : [],
        tpm_limit: row.tpm_limit !== null ? Number(row.tpm_limit) : null,
      };
    });

    await deps.invalidator.bumpConfigEpoch();
    return c.json({ unlocked: true, organization });
  });

  app.get("/admin/v1/rate-limit-overrides", requireAdmin, async (c) => {
    const query = parseQuery(c, rateLimitOverridesQuerySchema);
    const rows = await deps.db<RawOverrideRow[]>`
      SELECT
        r.id,
        r.scope_type,
        r.scope_id,
        r.organization_id,
        r.api_key_id,
        r.model_id,
        m.public_id AS model_public_id,
        o.name AS organization_name,
        k.name AS api_key_name,
        k.key_prefix AS api_key_prefix,
        r.rpm_limit,
        r.tpm_limit::text AS tpm_limit,
        r.max_concurrency,
        to_char(r.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
        to_char(r.updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
      FROM public.rate_limit_overrides r
      JOIN public.models m ON m.id = r.model_id
      JOIN public.organizations o ON o.id = r.organization_id
      LEFT JOIN public.api_keys k ON k.id = r.api_key_id
      WHERE (${query.organization_id ?? null}::uuid IS NULL OR r.organization_id = ${query.organization_id ?? null}::uuid)
        AND (${query.api_key_id ?? null}::uuid IS NULL OR r.api_key_id = ${query.api_key_id ?? null}::uuid)
        AND (${query.model_id ?? null}::uuid IS NULL OR r.model_id = ${query.model_id ?? null}::uuid)
        AND (${query.scope_type ?? null}::text IS NULL OR r.scope_type = ${query.scope_type ?? null}::text)
      ORDER BY r.updated_at DESC, r.id DESC
    `;
    return c.json({ items: rows.map(mapOverrideRow) });
  });

  app.put("/admin/v1/rate-limit-overrides", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, upsertRateLimitOverrideInputSchema);
    const ip = getClientIp(c);

    const override = await deps.db.begin("isolation level read committed", async (tx) => {
      const [model] = await tx<{ id: string; public_id: string }[]>`
        SELECT id, public_id FROM public.models WHERE id = ${input.model_id}::uuid
      `;
      if (!model) throw new GatewayError(404, "model_not_found", "Model not found");

      let organizationId: string;
      let apiKeyId: string | null = null;
      if (input.scope_type === "ORG") {
        const [org] = await tx<{ id: string }[]>`
          SELECT id FROM public.organizations WHERE id = ${input.scope_id}::uuid
        `;
        if (!org) throw new GatewayError(404, "organization_not_found", "Organization not found");
        organizationId = org.id;
      } else {
        const [key] = await tx<{ id: string; organization_id: string }[]>`
          SELECT id, organization_id FROM public.api_keys WHERE id = ${input.scope_id}::uuid
        `;
        if (!key) throw new GatewayError(404, "api_key_not_found", "API key not found");
        organizationId = key.organization_id;
        apiKeyId = key.id;
      }

      const [row] = await tx<RawOverrideRow[]>`
        INSERT INTO public.rate_limit_overrides (
          scope_type, scope_id, organization_id, api_key_id, model_id,
          rpm_limit, tpm_limit, max_concurrency, updated_at
        )
        VALUES (
          ${input.scope_type},
          ${input.scope_id}::uuid,
          ${organizationId}::uuid,
          ${apiKeyId}::uuid,
          ${input.model_id}::uuid,
          ${input.rpm_limit ?? null},
          ${input.tpm_limit !== undefined && input.tpm_limit !== null ? String(input.tpm_limit) : null}::bigint,
          ${input.max_concurrency ?? null},
          now()
        )
        ON CONFLICT (scope_type, scope_id, model_id) DO UPDATE SET
          rpm_limit = EXCLUDED.rpm_limit,
          tpm_limit = EXCLUDED.tpm_limit,
          max_concurrency = EXCLUDED.max_concurrency,
          updated_at = now()
        RETURNING
          id, scope_type, scope_id, organization_id, api_key_id, model_id,
          rpm_limit, tpm_limit::text AS tpm_limit, max_concurrency,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
          to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
      `;

      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId,
        action: "rate_limit_override.upsert",
        targetType: "rate_limit_override",
        targetId: row!.id,
        payload: {
          scope_type: input.scope_type,
          scope_id: input.scope_id,
          model_id: input.model_id,
          model_public_id: model.public_id,
          rpm_limit: input.rpm_limit ?? null,
          tpm_limit: input.tpm_limit ?? null,
          max_concurrency: input.max_concurrency ?? null,
        },
        ip,
      });

      return mapOverrideRow({ ...row!, model_public_id: model.public_id });
    });

    await deps.invalidator.bumpConfigEpoch();
    return c.json({ override });
  });

  app.delete("/admin/v1/rate-limit-overrides/:overrideId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const overrideId = requireUuid(c.req.param("overrideId"), "overrideId");
    const ip = getClientIp(c);

    await deps.db.begin("isolation level read committed", async (tx) => {
      const [deleted] = await tx<
        {
          id: string;
          organization_id: string;
          scope_type: string;
          scope_id: string;
          model_id: string;
        }[]
      >`
        DELETE FROM public.rate_limit_overrides
        WHERE id = ${overrideId}::uuid
        RETURNING id, organization_id, scope_type, scope_id, model_id
      `;
      if (!deleted) {
        throw new GatewayError(404, "override_not_found", "Rate limit override not found");
      }
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: deleted.organization_id,
        action: "rate_limit_override.delete",
        targetType: "rate_limit_override",
        targetId: deleted.id,
        payload: {
          scope_type: deleted.scope_type,
          scope_id: deleted.scope_id,
          model_id: deleted.model_id,
        },
        ip,
      });
    });

    await deps.invalidator.bumpConfigEpoch();
    return c.json({ deleted: true });
  });
}

export function registerClientRiskControlRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireClient = createSessionMiddleware(deps.db, deps.config, "client");

  app.get("/api/v1/orgs/:orgId/rate-limit-overrides", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const actor = await requireOrgMember(deps.db, orgId, auth.user.id);

    const [[orgRow], defaults, modelRows, overrideRows] = await Promise.all([
      deps.db<{ max_concurrency: number; rpm_limit: number | null; tpm_limit: string | null }[]>`
        SELECT max_concurrency, rpm_limit, tpm_limit::text
        FROM public.organizations
        WHERE id = ${orgId}::uuid
      `,
      loadDefaultOrgRateLimits(deps.db),
      deps.db<
        {
          id: string;
          public_id: string;
          display_name: string;
          default_rpm_limit: number | null;
          default_tpm_limit: string | null;
          default_max_concurrency: number | null;
        }[]
      >`
        SELECT id, public_id, display_name,
          default_rpm_limit, default_tpm_limit::text, default_max_concurrency
        FROM public.models
        WHERE enabled = true
        ORDER BY public_id ASC
      `,
      deps.db<RawOverrideRow[]>`
        SELECT
          r.id,
          r.scope_type,
          r.scope_id,
          r.organization_id,
          r.api_key_id,
          r.model_id,
          m.public_id AS model_public_id,
          k.name AS api_key_name,
          k.key_prefix AS api_key_prefix,
          r.rpm_limit,
          r.tpm_limit::text AS tpm_limit,
          r.max_concurrency,
          to_char(r.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
          to_char(r.updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
        FROM public.rate_limit_overrides r
        JOIN public.models m ON m.id = r.model_id
        LEFT JOIN public.api_keys k ON k.id = r.api_key_id
        WHERE r.organization_id = ${orgId}::uuid
          AND (
            ${actor.role !== "MEMBER"}::boolean
            OR r.scope_type = 'ORG'
            OR k.member_user_id = ${auth.user.id}::uuid
            OR k.created_by_user_id = ${auth.user.id}::uuid
          )
        ORDER BY r.scope_type ASC, m.public_id ASC, r.updated_at DESC
      `,
    ]);
    if (!orgRow) throw new GatewayError(404, "organization_not_found", "Organization not found");

    const orgTpm = orgRow.tpm_limit !== null ? Number(orgRow.tpm_limit) : null;
    const orgModelOverrideByModelId = new Map<string, RawOverrideRow>();
    for (const row of overrideRows) {
      if (row.scope_type === "ORG") orgModelOverrideByModelId.set(row.model_id, row);
    }

    const modelLimits = modelRows
      .map((m) => {
        const om = orgModelOverrideByModelId.get(m.id);
        const defTpm = m.default_tpm_limit !== null ? Number(m.default_tpm_limit) : null;
        const omTpm = om && om.tpm_limit !== null ? Number(om.tpm_limit) : null;
        const effRpm = om && om.rpm_limit !== null ? om.rpm_limit : m.default_rpm_limit;
        const effTpm = om && om.tpm_limit !== null ? omTpm : defTpm;
        const effConc =
          om && om.max_concurrency !== null ? om.max_concurrency : m.default_max_concurrency;
        return {
          model_id: m.id,
          model_public_id: m.public_id,
          display_name: m.display_name,
          default_rpm_limit: m.default_rpm_limit,
          default_tpm_limit: defTpm,
          default_max_concurrency: m.default_max_concurrency,
          effective_org_rpm_limit: effRpm,
          effective_org_tpm_limit: effTpm,
          effective_org_max_concurrency: effConc,
        };
      })
      .filter(
        (m) =>
          m.default_rpm_limit !== null ||
          m.default_tpm_limit !== null ||
          m.default_max_concurrency !== null ||
          orgModelOverrideByModelId.has(m.model_id),
      );

    return c.json({
      org_limits: {
        max_concurrency: orgRow.max_concurrency,
        rpm_limit: orgRow.rpm_limit,
        tpm_limit: orgTpm,
        effective_rpm_limit: computeEffectiveOrgLimit(orgRow.rpm_limit, defaults.defaultOrgRpm),
        effective_tpm_limit: computeEffectiveOrgLimit(orgTpm, defaults.defaultOrgTpm),
      },
      model_limits: modelLimits,
      items: overrideRows
        .filter((row) => actor.role !== "MEMBER" || row.scope_type === "API_KEY")
        .map(mapOverrideRow),
    });
  });

  app.put("/api/v1/orgs/:orgId/api-keys/:keyId/model-limits/:modelId", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const keyId = requireUuid(c.req.param("keyId"), "keyId");
    const modelId = requireUuid(c.req.param("modelId"), "modelId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const input = await parseJsonBody(c, upsertKeyModelLimitInputSchema);
    const ip = getClientIp(c);

    const override = await deps.db.begin("isolation level read committed", async (tx) => {
      const [key] = await tx<{ id: string }[]>`
          SELECT id FROM public.api_keys
          WHERE id = ${keyId}::uuid AND organization_id = ${orgId}::uuid
        `;
      if (!key) throw new GatewayError(404, "api_key_not_found", "API key not found");
      const [model] = await tx<{ id: string; public_id: string }[]>`
          SELECT id, public_id FROM public.models WHERE id = ${modelId}::uuid
        `;
      if (!model) throw new GatewayError(404, "model_not_found", "Model not found");

      const [row] = await tx<RawOverrideRow[]>`
          INSERT INTO public.rate_limit_overrides (
            scope_type, scope_id, organization_id, api_key_id, model_id,
            rpm_limit, tpm_limit, max_concurrency, updated_at
          )
          VALUES (
            'API_KEY',
            ${keyId}::uuid,
            ${orgId}::uuid,
            ${keyId}::uuid,
            ${modelId}::uuid,
            ${input.rpm_limit ?? null},
            ${input.tpm_limit !== undefined && input.tpm_limit !== null ? String(input.tpm_limit) : null}::bigint,
            ${input.max_concurrency ?? null},
            now()
          )
          ON CONFLICT (scope_type, scope_id, model_id) DO UPDATE SET
            rpm_limit = EXCLUDED.rpm_limit,
            tpm_limit = EXCLUDED.tpm_limit,
            max_concurrency = EXCLUDED.max_concurrency,
            updated_at = now()
          RETURNING
            id, scope_type, scope_id, organization_id, api_key_id, model_id,
            rpm_limit, tpm_limit::text AS tpm_limit, max_concurrency,
            to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
            to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
        `;

      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: orgId,
        action: "key_model_limit.upsert",
        targetType: "rate_limit_override",
        targetId: row!.id,
        payload: {
          api_key_id: keyId,
          model_id: modelId,
          model_public_id: model.public_id,
          rpm_limit: input.rpm_limit ?? null,
          tpm_limit: input.tpm_limit ?? null,
          max_concurrency: input.max_concurrency ?? null,
        },
        ip,
      });
      return mapOverrideRow({ ...row!, model_public_id: model.public_id });
    });

    await deps.invalidator.bumpConfigEpoch();
    return c.json({ override });
  });

  app.delete(
    "/api/v1/orgs/:orgId/api-keys/:keyId/model-limits/:modelId",
    requireClient,
    async (c) => {
      const auth = c.get("auth")!;
      const orgId = requireUuid(c.req.param("orgId"), "orgId");
      const keyId = requireUuid(c.req.param("keyId"), "keyId");
      const modelId = requireUuid(c.req.param("modelId"), "modelId");
      await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
      const ip = getClientIp(c);

      await deps.db.begin("isolation level read committed", async (tx) => {
        const [deleted] = await tx<{ id: string }[]>`
          DELETE FROM public.rate_limit_overrides
          WHERE scope_type = 'API_KEY'
            AND scope_id = ${keyId}::uuid
            AND organization_id = ${orgId}::uuid
            AND model_id = ${modelId}::uuid
          RETURNING id
        `;
        if (!deleted) {
          throw new GatewayError(404, "override_not_found", "API key model limit not found");
        }
        await writeAuditLog(tx, {
          actorUserId: auth.user.id,
          organizationId: orgId,
          action: "key_model_limit.delete",
          targetType: "rate_limit_override",
          targetId: deleted.id,
          payload: { api_key_id: keyId, model_id: modelId },
          ip,
        });
      });

      await deps.invalidator.bumpConfigEpoch();
      return c.json({ deleted: true });
    },
  );
}
