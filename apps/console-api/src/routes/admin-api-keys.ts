import {
  apiKeySpendWindowSchema,
  atomsSchema,
  GatewayError,
  ipCidrListSchema,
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
  sliceCursorPage,
  TS_ISO_FMT,
  writeAuditLog,
} from "../http.ts";
import {
  ADMIN_API_KEY_RETURNING,
  applyCommonApiKeyPatchFields,
  buildApiKeyDiffEntries,
  listApiKeysWithSpend,
  mapAdminApiKeyRow,
  resolveSpendLimitPatch,
  type ExistingApiKeyRow,
  type RawApiKeyRow,
} from "../lib/api-key-queries.ts";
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

    const [rows, [countRow]] = await Promise.all([
      listApiKeysWithSpend(deps.db, {
        organizationId: query.organization_id ?? null,
        includeInternal,
        enabled: enabledFilter,
        searchPattern,
        beforeCreatedAt: query.before_created_at ?? null,
        beforeId: query.before_id ?? null,
        limit: query.limit + 1,
      }),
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

    const page = sliceCursorPage(
      rows,
      query.limit,
      (last) => ({
        before_created_at: last.cursor_created_at ?? last.created_at,
        before_id: last.id,
      }),
      mapAdminApiKeyRow,
    );
    return c.json({
      items: page.items,
      next_cursor: page.nextCursor,
      total: Number(countRow?.total ?? "0"),
    });
  });

  app.patch("/admin/v1/api-keys/:keyId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const keyId = requireUuid(c.req.param("keyId"), "keyId");
    const input = await parseJsonBody(c, adminUpdateApiKeySchema);
    const ip = getClientIp(c);

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const [existing] = await tx<(ExistingApiKeyRow & { organization_id: string })[]>`
        SELECT
          id,
          organization_id,
          created_by_user_id,
          member_user_id,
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

      const spendPatch = resolveSpendLimitPatch(existing, input);
      if (spendPatch.missingWindow) {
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
      if (input.enabled !== undefined) {
        update
          .set("enabled", input.enabled)
          .set("disabled_by_admin", !input.enabled)
          .set("disabled_by_platform_admin", !input.enabled);
      }
      applyCommonApiKeyPatchFields(update, input, {
        normalizedCidrs,
        shouldWriteSpendWindow: spendPatch.shouldWriteSpendWindow,
        nextSpendWindow: spendPatch.nextSpendWindow,
      });

      if (update.isEmpty()) {
        throw new GatewayError(400, "validation_error", "At least one field must be provided");
      }

      const keyIdParam = update.addParam(keyId);
      const [updated] = await tx.unsafe<RawApiKeyRow[]>(
        `UPDATE public.api_keys k
         SET ${update.toSetClause()}
         FROM public.organizations o
         WHERE k.id = ${keyIdParam}::uuid
           AND o.id = k.organization_id
         RETURNING ${ADMIN_API_KEY_RETURNING}`,
        update.params,
      );

      const diffEntries = buildApiKeyDiffEntries(existing, input, {
        normalizedCidrs,
        shouldWriteSpendWindow: spendPatch.shouldWriteSpendWindow,
        nextSpendWindow: spendPatch.nextSpendWindow,
        trackDisabledByAdmin: true,
        trackDisabledByPlatformAdmin: true,
      });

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

      return { apiKey: mapAdminApiKeyRow(updated!), keyHash: existing.key_hash };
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

      const [revoked] = await tx.unsafe<RawApiKeyRow[]>(
        `UPDATE public.api_keys k
         SET
           enabled = false,
           disabled_by_admin = true,
           disabled_by_platform_admin = true,
           revoked_at = COALESCE(revoked_at, now())
         FROM public.organizations o
         WHERE k.id = $1::uuid
           AND o.id = k.organization_id
         RETURNING ${ADMIN_API_KEY_RETURNING}`,
        [keyId],
      );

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

      return { apiKey: mapAdminApiKeyRow(revoked!), keyHash: existing.key_hash };
    });

    await deps.invalidator.revokeApiKeyHashes([outcome.keyHash]);
    return c.json({ revoked: true, api_key: outcome.apiKey });
  });
}
