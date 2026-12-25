import {
  createApiKeyInputSchema,
  GatewayError,
  updateApiKeyInputSchema,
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
import {
  apiKeySelectColumns,
  applyCommonApiKeyPatchFields,
  buildApiKeyDiffEntries,
  listApiKeysWithSpend,
  mapApiKeyRow,
  resolveSpendLimitPatch,
  type ExistingApiKeyRow,
  type RawApiKeyRow,
} from "../lib/api-key-queries.ts";
import { createSessionMiddleware, generateApiKey, hashApiKey } from "../security.ts";
import { requireOrgMember } from "./client-orgs.ts";

export type { ExistingApiKeyRow };

const API_KEY_COLUMNS = apiKeySelectColumns("");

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
    if (!isCidrListSubset(normalizeCidrList(input.allowed_ip_cidrs, 128), existingCidrs)) {
      throw new GatewayError(403, "forbidden", "Members cannot clear or widen allowed_ip_cidrs");
    }
  }
  if (
    input.spend_limit_atoms !== undefined &&
    existing.spend_limit_atoms !== null &&
    (input.spend_limit_atoms === null ||
      BigInt(input.spend_limit_atoms) > BigInt(existing.spend_limit_atoms))
  ) {
    throw new GatewayError(403, "forbidden", "Members cannot clear or increase spend_limit_atoms");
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
  if (
    input.rpm_limit !== undefined &&
    existing.rpm_limit !== null &&
    (input.rpm_limit === null || input.rpm_limit > existing.rpm_limit)
  ) {
    throw new GatewayError(403, "forbidden", "Members cannot clear or increase rpm_limit");
  }
  if (
    input.tpm_limit !== undefined &&
    existing.tpm_limit !== null &&
    (input.tpm_limit === null || BigInt(input.tpm_limit) > BigInt(existing.tpm_limit))
  ) {
    throw new GatewayError(403, "forbidden", "Members cannot clear or increase tpm_limit");
  }
  if (
    input.max_concurrency !== undefined &&
    existing.max_concurrency !== null &&
    (input.max_concurrency === null || input.max_concurrency > existing.max_concurrency)
  ) {
    throw new GatewayError(403, "forbidden", "Members cannot clear or increase max_concurrency");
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
  if (
    input.expires_at !== undefined &&
    existing.expires_at !== null &&
    (input.expires_at === null || Date.parse(input.expires_at) > Date.parse(existing.expires_at))
  ) {
    throw new GatewayError(403, "forbidden", "Members cannot clear or extend expires_at");
  }
}

export function registerClientOrgApiKeyRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireClient = createSessionMiddleware(deps.db, deps.config, "client");

  app.get("/api/v1/orgs/:orgId/api-keys", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const actor = await requireOrgMember(deps.db, orgId, auth.user.id);
    const rows = await listApiKeysWithSpend(deps.db, {
      organizationId: orgId,
      memberUserId: actor.role === "MEMBER" ? auth.user.id : null,
    });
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
    const spendLimitAtoms = input.spend_limit_atoms ?? null;
    const spendLimitWindow = spendLimitAtoms === null ? null : (input.spend_limit_window ?? null);
    const { secretKey, keyPrefix } = generateApiKey();
    const keyHash = hashApiKey(secretKey, deps.config.keyPepper);
    const ip = getClientIp(c);
    const createdRow = await deps.db.begin("isolation level read committed", async (tx) => {
      const [row] = await tx.unsafe<RawApiKeyRow[]>(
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
          spendLimitAtoms,
          spendLimitWindow,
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
          id, created_by_user_id, member_user_id, name, key_hash,
          enabled, disabled_by_admin, disabled_by_platform_admin,
          to_char(revoked_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS revoked_at,
          allowed_models, allowed_ip_cidrs, tags, rpm_limit, tpm_limit::text,
          max_concurrency, spend_limit_atoms::text, spend_limit_window,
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
      if (actor.role === "MEMBER") assertMemberPatchRestrictions(existing, input);

      const spendPatch = resolveSpendLimitPatch(existing, input);
      if (spendPatch.missingWindow) {
        throw new GatewayError(
          400,
          "validation_error",
          "spend_limit_window is required when spend_limit_atoms is set",
        );
      }

      const update = createSqlUpdateBuilder();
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
      applyCommonApiKeyPatchFields(update, input, {
        normalizedCidrs,
        shouldWriteSpendWindow: spendPatch.shouldWriteSpendWindow,
        nextSpendWindow: spendPatch.nextSpendWindow,
      });
      if (input.enabled !== undefined) {
        update.set("enabled", input.enabled);
        if (actor.role !== "MEMBER") update.set("disabled_by_admin", !input.enabled);
      }
      if (update.isEmpty()) {
        throw new GatewayError(400, "validation_error", "At least one updatable field is required");
      }
      const keyIdParam = update.addParam(keyId);
      const orgIdParam = update.addParam(orgId);
      const [updated] = await tx.unsafe<RawApiKeyRow[]>(
        `UPDATE public.api_keys
         SET ${update.toSetClause()}
         WHERE id = ${keyIdParam}::uuid AND organization_id = ${orgIdParam}::uuid
         RETURNING ${API_KEY_COLUMNS}`,
        update.params,
      );
      const diffEntries = buildApiKeyDiffEntries(existing, input, {
        normalizedCidrs,
        shouldWriteSpendWindow: spendPatch.shouldWriteSpendWindow,
        nextSpendWindow: spendPatch.nextSpendWindow,
        trackDisabledByAdmin: actor.role !== "MEMBER",
        trackDisabledByPlatformAdmin: false,
      });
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

      const [revoked] = await tx.unsafe<RawApiKeyRow[]>(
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
    return c.json({ revoked: true, api_key: mapApiKeyRow(outcome.revoked) });
  });
}
