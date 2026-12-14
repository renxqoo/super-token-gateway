import { Hono } from "hono";
import {
  and,
  desc,
  eq,
  gt,
  ilike,
  isNotNull,
  isNull,
  or,
  sql,
  type SQL as DrizzleSQL,
} from "drizzle-orm";
import { z } from "zod";
import { GatewayError } from "@gateway/contracts";
import { applyApiKeyStatusAndModelFilters, fetchApiKeySpendBatch } from "./api-key-filters.ts";
import {
  createApiKeySchema,
  lockClientKeyScope,
  requireDeveloperKeyCapacity,
  requireDeveloperKeyRole,
  updateApiKeySchema,
} from "./api-key-capacity.ts";
import { playgroundOperations } from "@gateway/ai/values";
import { derivePlaygroundKey, requireUsablePlaygroundKey } from "../playground-key.ts";
import { resolveEnterpriseMemberDirectory } from "../enterprise-member-lookup.ts";
import { recordAuditLog, requireBillingAccountAccess, sha256Hex, type AuthUser } from "../auth.ts";
import {
  apiKeyRecords,
  orgMembers,
  users,
  type ConsoleDrizzle,
  type SpendLimitWindow,
} from "../db/schema.ts";
import {
  parseJsonBody,
  parseLimitOffset,
  parseUuid,
  requireClientAuth,
  safeFormatAtoms,
  sanitizeApiKeyForClient,
  toBillingAccountScope,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

export const clientApiKeyCreatorRoles = ["OWNER", "ADMIN", "DEVELOPER"] as const;

function revokeKeyFields() {
  return {
    enabled: false,
    allowedCidrs: [],
    revokedAt: sql`COALESCE(${apiKeyRecords.revokedAt}, now())`,
    desiredRevision: sql`${apiKeyRecords.desiredRevision} + 1`,
    syncStatus: "PENDING" as const,
    updatedAt: sql`now()`,
  };
}

async function abandonKey(orm: ConsoleDrizzle, keyId: string): Promise<void> {
  await orm.update(apiKeyRecords).set(revokeKeyFields()).where(eq(apiKeyRecords.id, keyId));
}

async function auditKeyCreation(
  orm: Pick<ConsoleDrizzle, "insert">,
  billingAccount: { orgId: string; id: string },
  user: AuthUser,
  keyId: string,
  body: z.output<typeof createApiKeySchema>,
  effectiveSpendLimit: string | null,
  action = "api_key.create",
) {
  await recordAuditLog(orm, {
    actor: user,
    orgId: billingAccount.orgId,
    action,
    targetType: "api_key",
    targetId: keyId,
    metadata: {
      billing_account_id: billingAccount.id,
      name: body.name,
      allowed_cidrs: body.allowed_cidrs,
      spend_limit_atoms: effectiveSpendLimit,
      spend_limit_window: body.spend_limit_window,
      expires_at: body.expires_at ?? null,
    },
  });
}

const playgroundKeyDurationMs = 30 * 60_000;

export async function issuePlaygroundKey(
  deps: ConsoleDeps,
  user: AuthUser,
  billingAccountId: string,
) {
  const { key } = await issueClientApiKey(
    deps,
    user,
    billingAccountId,
    {
      name: `playground:${user.email.slice(0, 48)}`,
      role: "INVOKER",
      allowed_cidrs: [],
      models: [],
      operations: [...playgroundOperations],
      tags: ["playground"],
      expires_at: new Date(Date.now() + playgroundKeyDurationMs).toISOString(),
      spend_limit_window: "LIFETIME",
    },
    true,
  );
  return key;
}

async function issueClientApiKey(
  deps: ConsoleDeps,
  user: AuthUser,
  billingAccountId: string,
  body: z.output<typeof createApiKeySchema>,
  playground = false,
) {
  const keyId = crypto.randomUUID();
  const issued = await deps.orm.transaction(async (tx) => {
    const { billingAccount, role, enterpriseMemberId } = await requireBillingAccountAccess(
      tx,
      user.id,
      billingAccountId,
      clientApiKeyCreatorRoles,
      true,
    );
    let targetMemberId = enterpriseMemberId;
    if (body.member_id) {
      if (!enterpriseMemberId || (role !== "OWNER" && role !== "ADMIN")) {
        throw new GatewayError(403, "forbidden", "Cannot issue a key for another member");
      }
      const [target] = await tx
        .select({ scopeId: orgMembers.scopeId })
        .from(orgMembers)
        .innerJoin(users, eq(users.id, orgMembers.userId))
        .where(
          and(
            eq(orgMembers.orgId, billingAccount.orgId),
            eq(orgMembers.scopeId, body.member_id.toLowerCase()),
            eq(orgMembers.enterpriseSynced, true),
            eq(orgMembers.enterpriseRemovalPending, false),
            eq(users.status, "ACTIVE"),
            eq(users.isPlatformAdmin, false),
          ),
        )
        .for("share", { of: orgMembers })
        .limit(1);
      if (!target) throw new GatewayError(404, "not_found", "Active enterprise member not found");
      targetMemberId = target.scopeId;
    }
    let effectiveSpendLimit = body.spend_limit_atoms ?? null;
    if (role === "DEVELOPER") {
      requireDeveloperKeyRole(body.role);
      if (billingAccount.developerKeySpendLimitAtoms !== null) {
        if (body.spend_limit_atoms === undefined) {
          effectiveSpendLimit = billingAccount.developerKeySpendLimitAtoms;
        } else if (
          body.spend_limit_atoms === null ||
          BigInt(body.spend_limit_atoms) > BigInt(billingAccount.developerKeySpendLimitAtoms)
        ) {
          throw new GatewayError(
            403,
            "forbidden",
            "API key spend limit exceeds the billing account policy for DEVELOPER role",
          );
        }
      }
    }

    const maximum = role === "DEVELOPER" ? billingAccount.developerMaxActiveKeys : null;
    const spendLimit = role === "DEVELOPER" ? billingAccount.developerKeySpendLimitAtoms : null;
    if (playground || maximum !== null) {
      await lockClientKeyScope(tx, billingAccountId, user.id);
    }
    if (playground) {
      const [record] = await tx
        .select()
        .from(apiKeyRecords)
        .where(
          and(
            eq(apiKeyRecords.billingAccountId, billingAccountId),
            eq(apiKeyRecords.createdBy, user.id),
            enterpriseMemberId
              ? eq(apiKeyRecords.enterpriseMemberId, enterpriseMemberId)
              : isNull(apiKeyRecords.enterpriseMemberId),
            isNotNull(apiKeyRecords.playgroundKeyDigest),
            isNull(apiKeyRecords.revokedAt),
            gt(apiKeyRecords.expiresAt, sql`clock_timestamp()`),
          ),
        )
        .orderBy(desc(apiKeyRecords.expiresAt), desc(apiKeyRecords.id))
        .limit(1);
      if (record) {
        requireUsablePlaygroundKey(record, spendLimit);
        return { billingAccount, effectiveSpendLimit, record, spendLimit };
      }
    }
    if (maximum !== null) {
      await requireDeveloperKeyCapacity(tx, {
        billingAccountId,
        userId: user.id,
        enterpriseMemberId,
        maximum,
      });
    }
    const [record] = await tx
      .insert(apiKeyRecords)
      .values({
        id: keyId,
        billingAccountId,
        createdBy: user.id,
        enterpriseMemberId: targetMemberId,
        name: body.name,
        keyPrefix: "pending",
        playgroundKeyDigest: playground
          ? sha256Hex(derivePlaygroundKey(keyId, deps.config.gatewayTokens.security))
          : null,
        role: body.role,
        allowedCidrs: body.allowed_cidrs,
        models: body.models,
        operations: body.operations,
        rpm: body.rpm ?? null,
        tpm: body.tpm ?? null,
        tags: body.tags,
        spendLimitAtoms: effectiveSpendLimit,
        spendLimitWindow: body.spend_limit_window as SpendLimitWindow,
        enabled: true,
        expiresAt: body.expires_at ? new Date(body.expires_at) : null,
        syncStatus: "PENDING",
      })
      .returning();
    if (playground) {
      await auditKeyCreation(
        tx,
        billingAccount,
        user,
        keyId,
        body,
        effectiveSpendLimit,
        "playground.session_key_mint",
      );
    }
    return { billingAccount, effectiveSpendLimit, record: record!, spendLimit };
  });
  const { billingAccount, effectiveSpendLimit, record, spendLimit } = issued;

  if (playground) {
    const key = derivePlaygroundKey(record.id, deps.config.gatewayTokens.security);
    if (sha256Hex(key) !== record.playgroundKeyDigest) {
      throw new GatewayError(403, "forbidden", "Playground session key is no longer permitted");
    }
    const ready =
      record.desiredRevision === record.syncedRevision && record.syncStatus === "SYNCED"
        ? record
        : (await deps.sync.admission.syncApiKey(record.id)).record;
    requireUsablePlaygroundKey(ready, spendLimit);
    if (
      ready.syncStatus !== "SYNCED" ||
      ready.desiredRevision !== ready.syncedRevision ||
      ready.keyPrefix !== key.slice(0, 12)
    ) {
      throw new GatewayError(
        502,
        "gateway_invalid_response",
        "Gateway did not sync the Playground key",
      );
    }
    return { record: ready, key };
  }

  try {
    const synced = await deps.sync.admission.syncApiKey(keyId);
    if (!synced.key)
      throw new GatewayError(502, "gateway_invalid_response", "Gateway did not return the new key");
    await auditKeyCreation(deps.orm, billingAccount, user, keyId, body, effectiveSpendLimit);
    return { record: synced.record, key: synced.key };
  } catch (err) {
    if (err instanceof GatewayError && err.status >= 400 && err.status < 500) {
      await deps.orm.delete(apiKeyRecords).where(eq(apiKeyRecords.id, keyId));
    } else {
      await abandonKey(deps.orm, keyId);
    }
    throw err;
  }
}

export function createApiKeyRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  const auth = requireClientAuth(deps);
  app.use("/billing-accounts/:billingAccountId/api-keys", auth);
  app.use("/billing-accounts/:billingAccountId/api-keys/*", auth);

  app.get("/billing-accounts/:billingAccountId/api-keys", async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { role, enterpriseMemberId } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
    );
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    const search = c.req.query("search")?.trim();
    const memberFilter = c.req.query("member_id")?.trim();
    const statusFilter = c.req.query("status")?.trim();
    const modelFilter = c.req.query("model")?.trim();
    const includeSpend = c.req.query("include_spend") === "true";
    const includeRevoked = c.req.query("include_revoked") === "true";
    const conds: DrizzleSQL[] = [eq(apiKeyRecords.billingAccountId, billingAccountId)];
    if (enterpriseMemberId && role !== "OWNER" && role !== "ADMIN") {
      conds.push(eq(apiKeyRecords.enterpriseMemberId, enterpriseMemberId));
    } else if (memberFilter) {
      conds.push(eq(apiKeyRecords.enterpriseMemberId, parseUuid(memberFilter, "member_id")));
    }
    if (statusFilter || modelFilter)
      applyApiKeyStatusAndModelFilters(conds, statusFilter, modelFilter);
    else if (!includeRevoked && c.req.query("include_revoked") !== undefined)
      conds.push(isNull(apiKeyRecords.revokedAt));
    if (search) {
      conds.push(
        or(
          ilike(apiKeyRecords.name, `%${search}%`),
          ilike(apiKeyRecords.keyPrefix, `%${search}%`),
        )!,
      );
    }
    const where = and(...conds);
    const [items, countRows] = await Promise.all([
      deps.orm
        .select()
        .from(apiKeyRecords)
        .where(where)
        .orderBy(desc(apiKeyRecords.createdAt), desc(apiKeyRecords.id))
        .limit(limit)
        .offset(offset),
      deps.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(apiKeyRecords)
        .where(where),
    ]);
    const [memberMap, spendMap] = await Promise.all([
      resolveEnterpriseMemberDirectory(
        deps.db,
        items.map((item) => item.enterpriseMemberId),
      ),
      includeSpend ? fetchApiKeySpendBatch(deps.gateway, items) : Promise.resolve(null),
    ]);
    return c.json({
      items: items.map((item) => {
        const sanitized = sanitizeApiKeyForClient(item);
        const owner = item.enterpriseMemberId ? memberMap.get(item.enterpriseMemberId) : undefined;
        return {
          ...sanitized,
          ...spendMap?.get(item.id),
          ...(owner ? { member_display_name: owner.display_name, member_email: owner.email } : {}),
        };
      }),
      total: Number(countRows[0]?.total ?? 0),
      limit,
      offset,
    });
  });

  app.post("/billing-accounts/:billingAccountId/api-keys", async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const body = await parseJsonBody(c, createApiKeySchema);

    const { record, key } = await issueClientApiKey(deps, user, billingAccountId, body);
    return c.json({ ...sanitizeApiKeyForClient(record), key }, 201);
  });

  app.patch("/billing-accounts/:billingAccountId/api-keys/:keyId", async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const keyId = parseUuid(c.req.param("keyId"), "keyId");
    const body = await parseJsonBody(c, updateApiKeySchema);
    const expiresAt =
      typeof body.expires_at === "string" ? new Date(body.expires_at) : body.expires_at;
    const touchesSpend =
      body.spend_limit_atoms !== undefined || body.spend_limit_window !== undefined;
    const touchesNonSpend =
      body.name !== undefined ||
      body.allowed_cidrs !== undefined ||
      body.models !== undefined ||
      body.operations !== undefined ||
      body.rpm !== undefined ||
      body.tpm !== undefined ||
      body.tags !== undefined ||
      body.enabled !== undefined ||
      body.expires_at !== undefined;

    const { billingAccount, existing, updated } = await deps.orm.transaction(async (tx) => {
      const { billingAccount, role, enterpriseMemberId } = await requireBillingAccountAccess(
        tx,
        user.id,
        billingAccountId,
        ["OWNER", "ADMIN", "FINANCE", "DEVELOPER"],
        true,
      );
      const [existing] = await tx
        .select()
        .from(apiKeyRecords)
        .where(
          and(
            eq(apiKeyRecords.id, keyId),
            eq(apiKeyRecords.billingAccountId, billingAccountId),
            role === "DEVELOPER"
              ? enterpriseMemberId
                ? eq(apiKeyRecords.enterpriseMemberId, enterpriseMemberId)
                : eq(apiKeyRecords.createdBy, user.id)
              : undefined,
          ),
        )
        .for("update")
        .limit(1);
      if (!existing) throw new GatewayError(404, "not_found", "API key not found");
      if (existing.revokedAt) {
        throw new GatewayError(409, "key_revoked", "Revoked API keys cannot be modified");
      }

      if (role === "FINANCE" && touchesNonSpend) {
        throw new GatewayError(
          403,
          "forbidden",
          "FINANCE role can only manage API key spend limits",
        );
      }
      if (role === "DEVELOPER") {
        requireDeveloperKeyRole(existing.role);
        if (touchesSpend) {
          throw new GatewayError(
            403,
            "forbidden",
            "Only OWNER, ADMIN, or FINANCE can modify API key spend limits",
          );
        }
        if (
          billingAccount.developerMaxActiveKeys !== null &&
          existing.expiresAt &&
          expiresAt !== undefined
        ) {
          await lockClientKeyScope(tx, billingAccountId, user.id);
          await requireDeveloperKeyCapacity(tx, {
            billingAccountId,
            userId: user.id,
            enterpriseMemberId,
            maximum: billingAccount.developerMaxActiveKeys,
            expiryChange: { previous: existing.expiresAt, next: expiresAt },
          });
        }
      }

      if (existing.playgroundKeyDigest && expiresAt !== undefined) {
        throw new GatewayError(
          409,
          "key_expiry_managed",
          "Playground key expiration is managed by the Console",
        );
      }

      const [updated] = await tx
        .update(apiKeyRecords)
        .set({
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.allowed_cidrs !== undefined ? { allowedCidrs: body.allowed_cidrs } : {}),
          ...(body.models !== undefined ? { models: body.models } : {}),
          ...(body.operations !== undefined ? { operations: body.operations } : {}),
          ...(body.rpm !== undefined ? { rpm: body.rpm } : {}),
          ...(body.tpm !== undefined ? { tpm: body.tpm } : {}),
          ...(body.tags !== undefined ? { tags: body.tags } : {}),
          ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
          ...(expiresAt !== undefined ? { expiresAt } : {}),
          ...(body.spend_limit_atoms !== undefined
            ? { spendLimitAtoms: body.spend_limit_atoms }
            : {}),
          ...(body.spend_limit_window !== undefined
            ? { spendLimitWindow: body.spend_limit_window as SpendLimitWindow }
            : {}),
          desiredRevision: sql`${apiKeyRecords.desiredRevision} + 1`,
          syncStatus: "PENDING",
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(apiKeyRecords.id, keyId),
            eq(apiKeyRecords.desiredRevision, existing.desiredRevision),
            isNull(apiKeyRecords.revokedAt),
          ),
        )
        .returning({ revision: apiKeyRecords.desiredRevision });
      if (!updated) throw new GatewayError(409, "key_changed", "API key changed during update");
      return { billingAccount, existing, updated };
    });

    try {
      const synced = await deps.sync.admission.syncApiKey(keyId);
      await recordAuditLog(deps.orm, {
        actor: user,
        orgId: billingAccount.orgId,
        action: "api_key.update",
        targetType: "api_key",
        targetId: keyId,
      });
      return c.json(sanitizeApiKeyForClient(synced.record));
    } catch (err) {
      if (err instanceof GatewayError && err.status >= 400 && err.status < 500) {
        await deps.orm
          .update(apiKeyRecords)
          .set({
            name: existing.name,
            allowedCidrs: existing.allowedCidrs,
            models: existing.models,
            operations: existing.operations,
            rpm: existing.rpm,
            tpm: existing.tpm,
            tags: existing.tags,
            enabled: existing.enabled,
            expiresAt: existing.expiresAt,
            spendLimitAtoms: existing.spendLimitAtoms,
            spendLimitWindow: existing.spendLimitWindow,
            desiredRevision: existing.desiredRevision,
            syncStatus: existing.syncStatus,
            lastSyncError: existing.lastSyncError,
            updatedAt: sql`now()`,
          })
          .where(
            and(
              eq(apiKeyRecords.id, keyId),
              eq(apiKeyRecords.desiredRevision, updated.revision),
              isNull(apiKeyRecords.revokedAt),
            ),
          );
      }
      throw err;
    }
  });

  app.get("/billing-accounts/:billingAccountId/api-keys/:keyId/spend", async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const keyId = parseUuid(c.req.param("keyId"), "keyId");
    const { billingAccount, role, enterpriseMemberId } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
    );
    const [existing] = await deps.orm
      .select({ id: apiKeyRecords.id })
      .from(apiKeyRecords)
      .where(
        and(
          eq(apiKeyRecords.id, keyId),
          eq(apiKeyRecords.billingAccountId, billingAccountId),
          enterpriseMemberId && role !== "OWNER" && role !== "ADMIN"
            ? eq(apiKeyRecords.enterpriseMemberId, enterpriseMemberId)
            : undefined,
        ),
      )
      .limit(1);
    if (!existing) throw new GatewayError(404, "not_found", "API key not found");
    const spend = await deps.gateway.getApiKeySpend(keyId);
    const scoped = toBillingAccountScope(spend, billingAccountId);
    return c.json({
      ...scoped,
      currency: billingAccount.currency,
      spent_decimal: safeFormatAtoms(spend.spent_atoms),
      reserved_decimal: safeFormatAtoms(spend.reserved_atoms),
      spend_limit_decimal:
        spend.spend_limit_atoms !== null ? safeFormatAtoms(spend.spend_limit_atoms) : null,
      remaining_decimal:
        spend.remaining_atoms !== null ? safeFormatAtoms(spend.remaining_atoms) : null,
    });
  });

  app.post("/billing-accounts/:billingAccountId/api-keys/:keyId/reset-spend", async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const keyId = parseUuid(c.req.param("keyId"), "keyId");
    const { billingAccount } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
      ["OWNER", "ADMIN", "FINANCE"],
    );
    const [existing] = await deps.orm
      .select({ id: apiKeyRecords.id })
      .from(apiKeyRecords)
      .where(and(eq(apiKeyRecords.id, keyId), eq(apiKeyRecords.billingAccountId, billingAccountId)))
      .limit(1);
    if (!existing) throw new GatewayError(404, "not_found", "API key not found");
    const spend = await deps.gateway.resetApiKeySpend(keyId, `reset by ${user.email}`);
    await recordAuditLog(deps.orm, {
      actor: user,
      orgId: billingAccount.orgId,
      action: "api_key.reset_spend",
      targetType: "api_key",
      targetId: keyId,
    });
    return c.json(toBillingAccountScope(spend, billingAccountId));
  });

  app.post("/billing-accounts/:billingAccountId/api-keys/:keyId/rotate", async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const keyId = parseUuid(c.req.param("keyId"), "keyId");
    const newKeyId = crypto.randomUUID();
    const { billingAccount, previousRevision } = await deps.orm.transaction(async (tx) => {
      const { billingAccount, role, enterpriseMemberId } = await requireBillingAccountAccess(
        tx,
        user.id,
        billingAccountId,
        ["OWNER", "ADMIN", "DEVELOPER"],
        true,
      );

      const [existing] = await tx
        .select()
        .from(apiKeyRecords)
        .where(
          and(
            eq(apiKeyRecords.id, keyId),
            eq(apiKeyRecords.billingAccountId, billingAccountId),
            role === "DEVELOPER"
              ? enterpriseMemberId
                ? eq(apiKeyRecords.enterpriseMemberId, enterpriseMemberId)
                : eq(apiKeyRecords.createdBy, user.id)
              : undefined,
          ),
        )
        .for("update");
      if (!existing) throw new GatewayError(404, "not_found", "API key not found");
      if (existing.revokedAt) {
        throw new GatewayError(409, "key_revoked", "Revoked API key cannot be rotated");
      }
      if (role === "DEVELOPER") {
        requireDeveloperKeyRole(existing.role);
        if (
          existing.spendLimitAtoms !== null ||
          billingAccount.developerKeySpendLimitAtoms !== null
        ) {
          throw new GatewayError(
            403,
            "forbidden",
            "Only OWNER or ADMIN can rotate a spend-limited API key",
          );
        }
      }
      await tx.insert(apiKeyRecords).values({
        id: newKeyId,
        billingAccountId,
        createdBy: user.id,
        rotatedFromKeyId: keyId,
        enterpriseMemberId: existing.enterpriseMemberId,
        name: existing.name,
        keyPrefix: "pending",
        role: existing.role,
        allowedCidrs: existing.allowedCidrs,
        models: existing.models,
        operations: existing.operations,
        rpm: existing.rpm,
        tpm: existing.tpm,
        tags: existing.tags,
        spendLimitAtoms: existing.spendLimitAtoms,
        spendLimitWindow: existing.spendLimitWindow,
        enabled: existing.enabled,
        expiresAt: existing.expiresAt,
        syncStatus: "PENDING",
      });
      return { billingAccount, previousRevision: existing.desiredRevision };
    });

    let syncedNew: Awaited<ReturnType<typeof deps.sync.admission.syncApiKey>>;
    try {
      syncedNew = await deps.sync.admission.syncApiKey(newKeyId);
      if (!syncedNew.key)
        throw new GatewayError(
          502,
          "gateway_invalid_response",
          "Gateway did not return the new key",
        );
    } catch (err) {
      if (err instanceof GatewayError && err.status >= 400 && err.status < 500) {
        await deps.orm.delete(apiKeyRecords).where(eq(apiKeyRecords.id, newKeyId));
      } else {
        await abandonKey(deps.orm, newKeyId);
      }
      throw err;
    }

    const [revoked] = await deps.orm
      .update(apiKeyRecords)
      .set(revokeKeyFields())
      .where(
        and(
          eq(apiKeyRecords.id, keyId),
          isNull(apiKeyRecords.revokedAt),
          eq(apiKeyRecords.desiredRevision, previousRevision),
        ),
      )
      .returning({ id: apiKeyRecords.id });
    if (!revoked) {
      await abandonKey(deps.orm, newKeyId);
      throw new GatewayError(409, "key_changed", "API key changed during rotation");
    }

    let oldKeyRevokePending = false;
    try {
      await deps.sync.admission.syncApiKey(keyId);
    } catch {
      oldKeyRevokePending = true;
    }

    await recordAuditLog(deps.orm, {
      actor: user,
      orgId: billingAccount.orgId,
      action: "api_key.rotate",
      targetType: "api_key",
      targetId: newKeyId,
      metadata: { rotated_from: keyId, old_key_revoke_pending: oldKeyRevokePending },
    });
    return c.json(
      {
        ...sanitizeApiKeyForClient(syncedNew.record),
        key: syncedNew.key,
        rotated_from: keyId,
        old_key_revoke_pending: oldKeyRevokePending,
      },
      201,
    );
  });

  app.delete("/billing-accounts/:billingAccountId/api-keys/:keyId", async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const keyId = parseUuid(c.req.param("keyId"), "keyId");
    const { billingAccount, role, enterpriseMemberId } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
      ["OWNER", "ADMIN", "DEVELOPER"],
    );
    const [existing] = await deps.orm
      .select()
      .from(apiKeyRecords)
      .where(
        and(
          eq(apiKeyRecords.id, keyId),
          eq(apiKeyRecords.billingAccountId, billingAccountId),
          role === "DEVELOPER"
            ? enterpriseMemberId
              ? eq(apiKeyRecords.enterpriseMemberId, enterpriseMemberId)
              : eq(apiKeyRecords.createdBy, user.id)
            : undefined,
        ),
      )
      .limit(1);
    if (!existing) throw new GatewayError(404, "not_found", "API key not found");
    if (role === "DEVELOPER") {
      requireDeveloperKeyRole(existing.role);
      if (existing.spendLimitAtoms !== null) {
        throw new GatewayError(
          403,
          "forbidden",
          "Only OWNER or ADMIN can revoke a spend-limited API key; disable it instead",
        );
      }
    }

    await abandonKey(deps.orm, keyId);
    await deps.sync.admission.syncApiKey(keyId);

    await recordAuditLog(deps.orm, {
      actor: user,
      orgId: billingAccount.orgId,
      action: "api_key.revoke",
      targetType: "api_key",
      targetId: keyId,
    });
    return c.json({ ok: true, id: keyId });
  });

  return app;
}
