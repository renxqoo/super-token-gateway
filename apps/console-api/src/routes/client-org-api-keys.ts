import { computeSpendWindowKey } from "@gateway/billing";
import {
  createApiKeyInputSchema,
  GatewayError,
  updateApiKeyInputSchema,
  type ApiKeyView,
  type UpdateApiKeyInput,
} from "@gateway/contracts";
import { isCidrListSubset, normalizeCidrList } from "@gateway/runtime";
import type { Hono } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  buildAuditChanges,
  createSqlUpdateBuilder,
  getClientIp,
  parseJsonBody,
  requireUuid,
  TS_ISO_FMT,
  writeAuditLog,
} from "../http.ts";
import { createSessionMiddleware, generateApiKey, hashApiKey } from "../security.ts";
import { requireOrgMember } from "./client-orgs.ts";

type ApiKeyRow = ApiKeyView & {
  disabled_by_platform_admin?: boolean | undefined;
  key_hash?: string | undefined;
};

export type ExistingApiKeyRow = {
  id: string;
  created_by_user_id: string | null;
  member_user_id: string | null;
  name: string;
  key_hash: string;
  enabled: boolean;
  disabled_by_admin: boolean;
  disabled_by_platform_admin?: boolean | undefined;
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
};

const API_KEY_COLUMNS = `
  id,
  organization_id,
  created_by_user_id,
  member_user_id,
  name,
  key_prefix,
  allowed_models,
  allowed_ip_cidrs,
  tags,
  rpm_limit,
  tpm_limit::bigint AS tpm_limit,
  max_concurrency,
  spend_limit_atoms::text,
  spend_limit_window,
  enabled,
  disabled_by_admin,
  disabled_by_platform_admin,
  to_char(revoked_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS revoked_at,
  to_char(expires_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS expires_at,
  to_char(last_used_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS last_used_at,
  to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at
`;

function mapApiKeyRow(
  row: Record<string, unknown>,
): ApiKeyView & { disabled_by_platform_admin: boolean } {
  const rawTpm = row.tpm_limit;
  return {
    id: String(row.id),
    organization_id: String(row.organization_id),
    created_by_user_id: row.created_by_user_id ? String(row.created_by_user_id) : null,
    member_user_id: row.member_user_id ? String(row.member_user_id) : null,
    name: String(row.name),
    key_prefix: String(row.key_prefix),
    allowed_models: Array.isArray(row.allowed_models)
      ? row.allowed_models.map((item) => String(item))
      : null,
    allowed_ip_cidrs: Array.isArray(row.allowed_ip_cidrs)
      ? row.allowed_ip_cidrs.map((item) => String(item))
      : [],
    tags: Array.isArray(row.tags) ? row.tags.map((item) => String(item)) : [],
    rpm_limit: typeof row.rpm_limit === "number" ? row.rpm_limit : null,
    tpm_limit: rawTpm !== null && rawTpm !== undefined ? Number(rawTpm) : null,
    max_concurrency: typeof row.max_concurrency === "number" ? row.max_concurrency : null,
    spend_limit_atoms:
      row.spend_limit_atoms !== null && row.spend_limit_atoms !== undefined
        ? String(row.spend_limit_atoms)
        : null,
    spend_limit_window: (row.spend_limit_window as ApiKeyView["spend_limit_window"]) ?? null,
    ...(row.current_spend_atoms !== undefined
      ? { current_spend_atoms: String(row.current_spend_atoms ?? "0") }
      : {}),
    ...(row.total_spend_atoms !== undefined
      ? { total_spend_atoms: String(row.total_spend_atoms ?? "0") }
      : {}),
    ...(row.current_spend_window_key !== undefined
      ? {
          current_spend_window_key: row.current_spend_window_key
            ? String(row.current_spend_window_key)
            : null,
        }
      : {}),
    enabled: Boolean(row.enabled),
    disabled_by_admin: Boolean(row.disabled_by_admin),
    disabled_by_platform_admin: Boolean(row.disabled_by_platform_admin),
    revoked_at: row.revoked_at ? String(row.revoked_at) : null,
    expires_at: row.expires_at ? String(row.expires_at) : null,
    last_used_at: row.last_used_at ? String(row.last_used_at) : null,
    created_at: String(row.created_at),
  };
}

export function assertMemberPatchRestrictions(
  existing: ExistingApiKeyRow,
  input: UpdateApiKeyInput,
): void {
  if (input.member_user_id !== undefined) {
    throw new GatewayError(403, "forbidden", "Members cannot modify member_user_id on API keys");
  }
  if (input.enabled === true && existing.disabled_by_platform_admin) {
    throw new GatewayError(
      403,
      "api_key_disabled_by_platform_admin",
      "API key was disabled by a platform administrator and cannot be re-enabled from the organization portal",
    );
  }
  if (input.enabled === true && !existing.enabled && existing.disabled_by_admin) {
    throw new GatewayError(
      403,
      "forbidden",
      "Members cannot re-enable an API key disabled by an administrator",
    );
  }
  const existingCidrs = Array.isArray(existing.allowed_ip_cidrs) ? existing.allowed_ip_cidrs : [];
  if (input.allowed_ip_cidrs !== undefined && existingCidrs.length > 0) {
    const normalizedInputCidrs = normalizeCidrList(input.allowed_ip_cidrs, 128);
    if (!isCidrListSubset(normalizedInputCidrs, existingCidrs)) {
      throw new GatewayError(403, "forbidden", "Members cannot clear or widen allowed_ip_cidrs");
    }
  }
  if (input.spend_limit_atoms !== undefined && existing.spend_limit_atoms !== null) {
    if (
      input.spend_limit_atoms === null ||
      BigInt(input.spend_limit_atoms) > BigInt(existing.spend_limit_atoms)
    ) {
      throw new GatewayError(
        403,
        "forbidden",
        "Members cannot clear or increase spend_limit_atoms",
      );
    }
  }
  if (
    input.spend_limit_window !== undefined &&
    existing.spend_limit_window !== null &&
    input.spend_limit_window !== existing.spend_limit_window
  ) {
    throw new GatewayError(
      403,
      "forbidden",
      "Members cannot modify an existing spend_limit_window",
    );
  }
  if (input.rpm_limit !== undefined && existing.rpm_limit !== null) {
    if (input.rpm_limit === null || input.rpm_limit > existing.rpm_limit) {
      throw new GatewayError(403, "forbidden", "Members cannot clear or increase rpm_limit");
    }
  }
  if (input.tpm_limit !== undefined && existing.tpm_limit !== null) {
    if (input.tpm_limit === null || BigInt(input.tpm_limit) > BigInt(existing.tpm_limit)) {
      throw new GatewayError(403, "forbidden", "Members cannot clear or increase tpm_limit");
    }
  }
  if (input.max_concurrency !== undefined && existing.max_concurrency !== null) {
    if (input.max_concurrency === null || input.max_concurrency > existing.max_concurrency) {
      throw new GatewayError(403, "forbidden", "Members cannot clear or increase max_concurrency");
    }
  }
  if (input.allowed_models !== undefined && existing.allowed_models !== null) {
    if (input.allowed_models === null) {
      throw new GatewayError(403, "forbidden", "Members cannot clear allowed_models");
    }
    const allowedSet = new Set(existing.allowed_models);
    if (input.allowed_models.some((model) => !allowedSet.has(model))) {
      throw new GatewayError(403, "forbidden", "Members cannot widen allowed_models");
    }
  }
  if (input.expires_at !== undefined && existing.expires_at !== null) {
    if (
      input.expires_at === null ||
      Date.parse(input.expires_at) > Date.parse(existing.expires_at)
    ) {
      throw new GatewayError(403, "forbidden", "Members cannot clear or extend expires_at");
    }
  }
}

export function registerClientOrgApiKeyRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireClient = createSessionMiddleware(deps.db, deps.config, "client");

  app.get("/api/v1/orgs/:orgId/api-keys", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const actor = await requireOrgMember(deps.db, orgId, auth.user.id);
    const nowMs = Date.now();
    const dailyKey = computeSpendWindowKey("DAILY", nowMs);
    const monthlyKey = computeSpendWindowKey("MONTHLY", nowMs);
    const rows =
      actor.role === "MEMBER"
        ? await deps.db.unsafe<Record<string, unknown>[]>(
            `SELECT
               k.id,
               k.organization_id,
               k.created_by_user_id,
               k.member_user_id,
               k.name,
               k.key_prefix,
               k.allowed_models,
               k.allowed_ip_cidrs,
               k.tags,
               k.rpm_limit,
               k.tpm_limit::bigint AS tpm_limit,
               k.max_concurrency,
               k.spend_limit_atoms::text,
               k.spend_limit_window,
               GREATEST(
                 coalesce(bl.spent_atoms, 0),
                 coalesce(u.total_spend_atoms, 0),
                 coalesce(b.spent_atoms, 0)
               )::text AS total_spend_atoms,
               CASE
                 WHEN k.spend_limit_window IS NOT NULL THEN coalesce(b.spent_atoms, 0)
                 ELSE GREATEST(coalesce(bl.spent_atoms, 0), coalesce(u.total_spend_atoms, 0))
               END::text AS current_spend_atoms,
               CASE k.spend_limit_window
                 WHEN 'DAILY' THEN $3
                 WHEN 'MONTHLY' THEN $4
                 WHEN 'LIFETIME' THEN 'LIFETIME'
                 ELSE NULL
               END AS current_spend_window_key,
               k.enabled,
               k.disabled_by_admin,
               k.disabled_by_platform_admin,
               to_char(k.revoked_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS revoked_at,
               to_char(k.expires_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS expires_at,
               to_char(k.last_used_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS last_used_at,
               to_char(k.created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at
             FROM public.api_keys k
             LEFT JOIN public.api_key_spend_buckets b
               ON b.api_key_id = k.id
               AND b.window_key = CASE k.spend_limit_window
                 WHEN 'DAILY' THEN $3
                 WHEN 'MONTHLY' THEN $4
                 WHEN 'LIFETIME' THEN 'LIFETIME'
                 ELSE NULL
               END
             LEFT JOIN public.api_key_spend_buckets bl
               ON bl.api_key_id = k.id
               AND bl.window_key = 'LIFETIME'
             LEFT JOIN (
               SELECT
                 api_key_id,
                 GREATEST(coalesce(sum(customer_cost_atoms - refunded_atoms), 0), 0)::bigint AS total_spend_atoms
               FROM public.usage_daily_rollups
               WHERE organization_id = $1::uuid
                 AND api_key_id <> '00000000-0000-0000-0000-000000000000'::uuid
               GROUP BY api_key_id
             ) u ON u.api_key_id = k.id
             WHERE k.organization_id = $1::uuid
               AND k.member_user_id = $2::uuid
             ORDER BY k.created_at DESC`,
            [orgId, auth.user.id, dailyKey, monthlyKey],
          )
        : await deps.db.unsafe<Record<string, unknown>[]>(
            `SELECT
               k.id,
               k.organization_id,
               k.created_by_user_id,
               k.member_user_id,
               k.name,
               k.key_prefix,
               k.allowed_models,
               k.allowed_ip_cidrs,
               k.tags,
               k.rpm_limit,
               k.tpm_limit::bigint AS tpm_limit,
               k.max_concurrency,
               k.spend_limit_atoms::text,
               k.spend_limit_window,
               GREATEST(
                 coalesce(bl.spent_atoms, 0),
                 coalesce(u.total_spend_atoms, 0),
                 coalesce(b.spent_atoms, 0)
               )::text AS total_spend_atoms,
               CASE
                 WHEN k.spend_limit_window IS NOT NULL THEN coalesce(b.spent_atoms, 0)
                 ELSE GREATEST(coalesce(bl.spent_atoms, 0), coalesce(u.total_spend_atoms, 0))
               END::text AS current_spend_atoms,
               CASE k.spend_limit_window
                 WHEN 'DAILY' THEN $2
                 WHEN 'MONTHLY' THEN $3
                 WHEN 'LIFETIME' THEN 'LIFETIME'
                 ELSE NULL
               END AS current_spend_window_key,
               k.enabled,
               k.disabled_by_admin,
               k.disabled_by_platform_admin,
               to_char(k.revoked_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS revoked_at,
               to_char(k.expires_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS expires_at,
               to_char(k.last_used_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS last_used_at,
               to_char(k.created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at
             FROM public.api_keys k
             LEFT JOIN public.api_key_spend_buckets b
               ON b.api_key_id = k.id
               AND b.window_key = CASE k.spend_limit_window
                 WHEN 'DAILY' THEN $2
                 WHEN 'MONTHLY' THEN $3
                 WHEN 'LIFETIME' THEN 'LIFETIME'
                 ELSE NULL
               END
             LEFT JOIN public.api_key_spend_buckets bl
               ON bl.api_key_id = k.id
               AND bl.window_key = 'LIFETIME'
             LEFT JOIN (
               SELECT
                 api_key_id,
                 GREATEST(coalesce(sum(customer_cost_atoms - refunded_atoms), 0), 0)::bigint AS total_spend_atoms
               FROM public.usage_daily_rollups
               WHERE organization_id = $1::uuid
                 AND api_key_id <> '00000000-0000-0000-0000-000000000000'::uuid
               GROUP BY api_key_id
             ) u ON u.api_key_id = k.id
             WHERE k.organization_id = $1::uuid
             ORDER BY k.created_at DESC`,
            [orgId, dailyKey, monthlyKey],
          );
    return c.json({ items: rows.map(mapApiKeyRow) });
  });

  app.post("/api/v1/orgs/:orgId/api-keys", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const actor = await requireOrgMember(deps.db, orgId, auth.user.id);
    const input = await parseJsonBody(c, createApiKeyInputSchema);
    let memberUserId: string | null = input.member_user_id ?? null;
    if (actor.role === "MEMBER") {
      const [orgPolicy] = await deps.db<{ allow_member_key_creation: boolean }[]>`
        SELECT allow_member_key_creation
        FROM public.organizations
        WHERE id = ${orgId}::uuid
      `;
      if (orgPolicy && !orgPolicy.allow_member_key_creation) {
        throw new GatewayError(
          403,
          "member_key_creation_disabled",
          "Organization policy does not allow members to create API keys",
        );
      }
      if (input.member_user_id !== undefined && input.member_user_id !== auth.user.id) {
        throw new GatewayError(
          403,
          "forbidden",
          "Members can only bind API keys to their own user account",
        );
      }
      memberUserId = auth.user.id;
    }
    if (memberUserId !== null) {
      const [member] = await deps.db<{ user_id: string }[]>`
        SELECT user_id
        FROM public.org_members
        WHERE organization_id = ${orgId}::uuid AND user_id = ${memberUserId}::uuid
      `;
      if (!member) {
        throw new GatewayError(
          400,
          "member_not_found",
          "member_user_id must belong to this organization",
        );
      }
    }
    const normalizedCidrs =
      input.allowed_ip_cidrs !== undefined ? normalizeCidrList(input.allowed_ip_cidrs, 128) : [];
    const { secretKey, keyPrefix } = generateApiKey();
    const keyHash = hashApiKey(secretKey, deps.config.keyPepper);
    const ip = getClientIp(c);
    const createdRow = await deps.db.begin("isolation level read committed", async (tx) => {
      const [row] = await tx.unsafe<Record<string, unknown>[]>(
        `INSERT INTO public.api_keys (
           organization_id, created_by_user_id, member_user_id, name, key_prefix, key_hash,
           allowed_models, allowed_ip_cidrs, tags, rpm_limit, tpm_limit, max_concurrency,
           spend_limit_atoms, spend_limit_window, expires_at
         )
         VALUES (
           $1::uuid, $2::uuid, $3::uuid, $4, $5, $6,
           $7::text[], $8::text[], $9::text[], $10, $11::bigint, $12,
           $13::bigint, $14, $15::timestamptz
         )
         RETURNING ${API_KEY_COLUMNS}`,
        [
          orgId,
          auth.user.id,
          memberUserId,
          input.name,
          keyPrefix,
          keyHash,
          input.allowed_models ?? null,
          normalizedCidrs,
          input.tags ?? [],
          input.rpm_limit ?? null,
          input.tpm_limit !== undefined && input.tpm_limit !== null
            ? String(input.tpm_limit)
            : null,
          input.max_concurrency ?? null,
          input.spend_limit_atoms ?? null,
          input.spend_limit_window ?? null,
          input.expires_at ?? null,
        ],
      );
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: orgId,
        action: "api_key.create",
        targetType: "api_key",
        targetId: String(row!.id),
        payload: {
          name: input.name,
          key_prefix: keyPrefix,
          member_user_id: memberUserId,
          tags: input.tags ?? [],
        },
        ip,
      });
      return row!;
    });
    return c.json({ api_key: mapApiKeyRow(createdRow), secret_key: secretKey }, 201);
  });

  app.patch("/api/v1/orgs/:orgId/api-keys/:keyId", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const keyId = requireUuid(c.req.param("keyId"), "keyId");
    const input = await parseJsonBody(c, updateApiKeyInputSchema);

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const actor = await requireOrgMember(tx, orgId, auth.user.id);
      const [existing] = await tx<ExistingApiKeyRow[]>`
        SELECT
          id,
          created_by_user_id,
          member_user_id,
          name,
          key_hash,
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
        WHERE id = ${keyId}::uuid AND organization_id = ${orgId}::uuid
        FOR UPDATE
      `;
      if (!existing) throw new GatewayError(404, "api_key_not_found", "API key not found");
      if (actor.role === "MEMBER" && existing.member_user_id !== auth.user.id) {
        throw new GatewayError(403, "forbidden", "Members can only update their own API keys");
      }
      if (input.enabled === true && existing.revoked_at !== null) {
        throw new GatewayError(409, "api_key_revoked", "Revoked API keys cannot be re-enabled");
      }
      if (input.enabled === true && existing.disabled_by_platform_admin) {
        throw new GatewayError(
          403,
          "api_key_disabled_by_platform_admin",
          "API key was disabled by a platform administrator and cannot be re-enabled from the organization portal",
        );
      }
      if (actor.role === "MEMBER") {
        assertMemberPatchRestrictions(existing, input);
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
      if (input.name !== undefined) update.set("name", input.name);
      if (input.member_user_id !== undefined) {
        if (input.member_user_id !== null) {
          const [member] = await tx<{ user_id: string }[]>`
            SELECT user_id
            FROM public.org_members
            WHERE organization_id = ${orgId}::uuid AND user_id = ${input.member_user_id}::uuid
          `;
          if (!member) {
            throw new GatewayError(
              400,
              "member_not_found",
              "member_user_id must belong to this organization",
            );
          }
        }
        update.set("member_user_id", input.member_user_id, "::uuid");
      }
      const normalizedCidrs =
        input.allowed_ip_cidrs !== undefined
          ? normalizeCidrList(input.allowed_ip_cidrs, 128)
          : undefined;
      if (input.allowed_models !== undefined) {
        update.set("allowed_models", input.allowed_models, "::text[]");
      }
      if (normalizedCidrs !== undefined) {
        update.set("allowed_ip_cidrs", normalizedCidrs, "::text[]");
      }
      if (input.tags !== undefined) update.set("tags", input.tags, "::text[]");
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
      if (input.enabled !== undefined) {
        update.set("enabled", input.enabled);
        if (actor.role !== "MEMBER") {
          update.set("disabled_by_admin", !input.enabled);
        }
      }
      if (input.expires_at !== undefined) {
        update.set("expires_at", input.expires_at, "::timestamptz");
      }

      if (update.isEmpty()) {
        throw new GatewayError(400, "validation_error", "At least one updatable field is required");
      }
      const keyIdParam = update.addParam(keyId);
      const orgIdParam = update.addParam(orgId);
      const [updated] = await tx.unsafe<Record<string, unknown>[]>(
        `UPDATE public.api_keys
         SET ${update.toSetClause()}
         WHERE id = ${keyIdParam}::uuid AND organization_id = ${orgIdParam}::uuid
         RETURNING ${API_KEY_COLUMNS}`,
        update.params,
      );
      const diffEntries: [string, unknown, unknown][] = [];
      if (input.name !== undefined) diffEntries.push(["name", existing.name, input.name]);
      if (input.member_user_id !== undefined) {
        diffEntries.push(["member_user_id", existing.member_user_id, input.member_user_id]);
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
      if (input.tags !== undefined) {
        diffEntries.push(["tags", Array.isArray(existing.tags) ? existing.tags : [], input.tags]);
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
      if (input.enabled !== undefined) {
        diffEntries.push(["enabled", existing.enabled, input.enabled]);
        if (actor.role !== "MEMBER") {
          diffEntries.push(["disabled_by_admin", existing.disabled_by_admin, !input.enabled]);
        }
      }
      if (input.expires_at !== undefined) {
        diffEntries.push(["expires_at", existing.expires_at, input.expires_at]);
      }
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: orgId,
        action: "api_key.update",
        targetType: "api_key",
        targetId: keyId,
        payload: {
          updated_fields: Object.keys(input),
          changes: buildAuditChanges(diffEntries),
        },
        ip: getClientIp(c),
      });
      return { updated: updated!, keyHash: existing.key_hash };
    });
    if (input.enabled === false) {
      await deps.invalidator.revokeApiKeyHashes([outcome.keyHash]);
    } else if (input.enabled === true) {
      await deps.invalidator.clearApiKeyTombstones([outcome.keyHash]);
    } else {
      await deps.invalidator.bumpConfigEpoch();
    }
    return c.json({ api_key: mapApiKeyRow(outcome.updated) });
  });

  app.delete("/api/v1/orgs/:orgId/api-keys/:keyId", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const keyId = requireUuid(c.req.param("keyId"), "keyId");

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const actor = await requireOrgMember(tx, orgId, auth.user.id);
      const [existing] = await tx<
        { id: string; member_user_id: string | null; key_hash: string }[]
      >`
        SELECT id, member_user_id, key_hash
        FROM public.api_keys
        WHERE id = ${keyId}::uuid AND organization_id = ${orgId}::uuid
        FOR UPDATE
      `;
      if (!existing) throw new GatewayError(404, "api_key_not_found", "API key not found");
      if (actor.role === "MEMBER" && existing.member_user_id !== auth.user.id) {
        throw new GatewayError(403, "forbidden", "Members can only revoke their own API keys");
      }

      const [revoked] = await tx.unsafe<ApiKeyRow[]>(
        `UPDATE public.api_keys
         SET enabled = false, revoked_at = COALESCE(revoked_at, now())
         WHERE id = $1::uuid AND organization_id = $2::uuid
         RETURNING ${API_KEY_COLUMNS}`,
        [keyId, orgId],
      );
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: orgId,
        action: "api_key.revoke",
        targetType: "api_key",
        targetId: keyId,
        payload: { api_key_id: keyId },
        ip: getClientIp(c),
      });
      return { revoked: revoked!, keyHash: existing.key_hash };
    });
    await deps.invalidator.revokeApiKeyHashes([outcome.keyHash]);
    return c.json({
      revoked: true,
      api_key: mapApiKeyRow(outcome.revoked as unknown as Record<string, unknown>),
    });
  });
}
