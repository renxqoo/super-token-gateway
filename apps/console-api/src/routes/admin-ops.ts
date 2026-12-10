import { Hono } from "hono";
import {
  and,
  count,
  desc,
  eq,
  getTableColumns,
  gte,
  ilike,
  isNull,
  lt,
  lte,
  or,
  sql,
  type SQL as DrizzleSQL,
} from "drizzle-orm";
import { z } from "zod";
import { GatewayError } from "@gateway/contracts";
import { hashPassword, recordAuditLog } from "../auth.ts";
import { listPendingSyncItems, type PendingSyncEntityType } from "../pending-sync.ts";
import { identifyRequestLogUsers, type GatewayRequestLogPage } from "../request-log-users.ts";
import { syncEnterpriseMember } from "../enterprise-members.ts";
import {
  consoleAuditLogs,
  organizations,
  billingAccounts,
  sessions,
  users,
  channels,
  routes,
} from "../db/schema.ts";
import {
  nonNegativeAtomsSchema,
  parseIsoDatetimeParam,
  parseJsonBody,
  parseLimitOffset,
  parseOptionalJsonObject,
  parseUuid,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

const jsonObjectSchema = z.record(z.string(), z.unknown());

const adminUserFields = {
  id: users.id,
  email: users.email,
  display_name: users.displayName,
  is_platform_admin: users.isPlatformAdmin,
  status: users.status,
  last_login_at: sql<
    string | null
  >`(SELECT to_char(max(s.created_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') FROM public.sessions s WHERE s.user_id = "users"."id")`,
  created_at: users.createdAt,
};

const updateUserSchema = z
  .object({
    status: z.enum(["ACTIVE", "SUSPENDED"]).optional(),
    is_platform_admin: z.boolean().optional(),
  })
  .strict();

const resetUserPasswordSchema = z
  .object({
    password: z.string().min(8).max(128),
  })
  .strict();

const updateOrgStatusSchema = z
  .object({
    status: z.enum(["ACTIVE", "SUSPENDED"]),
  })
  .strict();

const adminUpdateBillingAccountSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    rpm: z.number().int().min(1).max(10_000_000).optional(),
    tpm: z.number().int().min(1).max(9_007_199_254_740_991).optional(),
    concurrency: z.number().int().min(1).max(1_000_000).optional(),
    customer_group_id: z.string().trim().min(1).max(120).nullable().optional(),
    developer_key_spend_limit_atoms: nonNegativeAtomsSchema.nullable().optional(),
    developer_max_active_keys: z.number().int().min(1).max(1000).nullable().optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

async function syncReleasedChannelBindings(deps: ConsoleDeps, release: Record<string, unknown>) {
  try {
    await deps.sync.refreshChannelBindings(release.channel_bindings);
  } catch {
    console.error(
      JSON.stringify({
        service: "console-api",
        level: "error",
        event: "plugin_release_binding_projection_failed",
        release_id: release.id,
      }),
    );
  }
}

export function createAdminOpsRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();

  app.get("/plugins", async (c) => {
    return c.json(await deps.gateway.listPlugins(c.req.query("capability")));
  });

  app.get("/plugins/builtins", async (c) => {
    return c.json(await deps.gateway.listBuiltinPlugins(c.req.query("capability")));
  });

  app.post("/plugins/builtins/:name/install", async (c) => {
    const actor = c.get("user");
    const name = c.req.param("name");
    const body = await parseOptionalJsonObject(c);
    const res = await deps.gateway.installBuiltinPlugin(name, body);
    await recordAuditLog(deps.orm, {
      actor,
      action: "admin.plugin.install_builtin",
      targetType: "plugin",
      targetId: name,
    });
    return c.json(res);
  });

  app.put("/plugins", async (c) => {
    const actor = c.get("user");
    const body = await parseJsonBody(c, jsonObjectSchema);
    const res = await deps.gateway.upsertPlugin(body);
    await recordAuditLog(deps.orm, {
      actor,
      action: "admin.plugin.upsert",
      targetType: "plugin",
      targetId: String(res.id ?? "unknown"),
    });
    return c.json(res);
  });

  app.post("/plugin-releases/validate", async (c) => {
    const body = await parseJsonBody(c, jsonObjectSchema);
    return c.json(await deps.gateway.validatePluginRelease(body));
  });

  app.post("/plugin-releases", async (c) => {
    const actor = c.get("user");
    const body = await parseJsonBody(c, jsonObjectSchema);
    const res = await deps.gateway.publishPluginRelease(body);
    await syncReleasedChannelBindings(deps, res);
    await recordAuditLog(deps.orm, {
      actor,
      action: "admin.plugin_release.publish",
      targetType: "plugin_release",
      targetId: String(body.id ?? "unknown"),
    });
    return c.json(res);
  });

  app.post("/plugin-releases/:releaseId/rollback", async (c) => {
    const actor = c.get("user");
    const releaseId = parseUuid(c.req.param("releaseId"), "releaseId");
    const body = await parseJsonBody(c, jsonObjectSchema);
    const res = await deps.gateway.rollbackPluginRelease(releaseId, body);
    await syncReleasedChannelBindings(deps, res);
    await recordAuditLog(deps.orm, {
      actor,
      action: "admin.plugin_release.rollback",
      targetType: "plugin_release",
      targetId: releaseId,
    });
    return c.json(res);
  });

  app.post("/plugins/:pluginId/revoke", async (c) => {
    const actor = c.get("user");
    const pluginId = parseUuid(c.req.param("pluginId"), "pluginId");
    const body = await parseJsonBody(
      c,
      z.object({ reason: z.string().trim().min(1).max(1024) }).strict(),
    );
    const res = await deps.gateway.revokePlugin(pluginId, body.reason);
    await recordAuditLog(deps.orm, {
      actor,
      action: "admin.plugin.revoke",
      targetType: "plugin",
      targetId: pluginId,
      metadata: { reason: body.reason },
    });
    return c.json(res);
  });

  app.post("/providers/preview", async (c) => {
    const body = await parseJsonBody(c, jsonObjectSchema);
    return c.json(await deps.gateway.previewProvider(body));
  });

  app.get("/request-logs", async (c) => {
    const page = (await deps.gateway.listRequestLogs(c.req.query())) as GatewayRequestLogPage;
    return c.json({ ...page, items: await identifyRequestLogUsers(deps.db, page.items) });
  });

  app.get("/audit-logs", async (c) => {
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    const actor = c.req.query("actor")?.trim();
    const action = c.req.query("action")?.trim();
    const targetType = c.req.query("target_type")?.trim();
    const targetId = c.req.query("target_id")?.trim();
    const from = parseIsoDatetimeParam(c.req.query("from"), "from");
    const to = parseIsoDatetimeParam(c.req.query("to"), "to");
    const conds: DrizzleSQL[] = [];
    if (actor) {
      const parsedUuid = z.uuid().safeParse(actor);
      conds.push(
        parsedUuid.success
          ? or(
              eq(consoleAuditLogs.actorUserId, parsedUuid.data.toLowerCase()),
              ilike(consoleAuditLogs.actorEmail, `%${actor}%`),
            )!
          : ilike(consoleAuditLogs.actorEmail, `%${actor}%`),
      );
    }
    if (action) conds.push(ilike(consoleAuditLogs.action, `%${action}%`));
    if (targetType) conds.push(eq(consoleAuditLogs.targetType, targetType));
    if (targetId) conds.push(ilike(consoleAuditLogs.targetId, `%${targetId}%`));
    if (from) conds.push(gte(consoleAuditLogs.createdAt, from));
    if (to) conds.push(lte(consoleAuditLogs.createdAt, to));
    const where = conds.length > 0 ? and(...conds) : undefined;
    const [items, countRows] = await Promise.all([
      deps.orm
        .select()
        .from(consoleAuditLogs)
        .where(where)
        .orderBy(desc(consoleAuditLogs.createdAt), desc(consoleAuditLogs.id))
        .limit(limit)
        .offset(offset),
      deps.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(consoleAuditLogs)
        .where(where),
    ]);
    return c.json({ items, total: Number(countRows[0]?.total ?? 0), limit, offset });
  });

  app.get("/users", async (c) => {
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    const search = c.req.query("search")?.trim();
    const status = c.req.query("status")?.trim();
    const isAdmin = c.req.query("is_platform_admin")?.trim();
    const conds: DrizzleSQL[] = [];
    if (search) {
      conds.push(or(ilike(users.email, `%${search}%`), ilike(users.displayName, `%${search}%`))!);
    }
    if (status === "ACTIVE" || status === "SUSPENDED" || status === "PENDING_ACTIVATION") {
      conds.push(eq(users.status, status));
    }
    if (isAdmin === "true" || isAdmin === "false") {
      conds.push(eq(users.isPlatformAdmin, isAdmin === "true"));
    }
    const where = conds.length > 0 ? and(...conds) : undefined;
    const [items, countRows] = await Promise.all([
      deps.orm
        .select({
          ...adminUserFields,
          org_count: sql<number>`(SELECT count(*)::int FROM public.org_members om WHERE om.user_id = "users"."id")`,
          billing_account_count: sql<number>`(SELECT count(DISTINCT ba.id)::int FROM public.org_members om JOIN public.billing_accounts ba ON ba.org_id = om.org_id WHERE om.user_id = "users"."id")`,
        })
        .from(users)
        .where(where)
        .orderBy(desc(users.createdAt), users.id)
        .limit(limit)
        .offset(offset),
      deps.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(users)
        .where(where),
    ]);
    return c.json({ items, total: Number(countRows[0]?.total ?? 0), limit, offset });
  });

  app.get("/users/:userId", async (c) => {
    const userId = parseUuid(c.req.param("userId"), "userId");
    const [user] = await deps.orm.select(adminUserFields).from(users).where(eq(users.id, userId));
    if (!user) throw new GatewayError(404, "not_found", "User not found");
    const organizations = await deps.db`
      WITH memberships AS (
        SELECT m.org_id, m.scope_id AS member_id, m.role, m.created_at AS joined_at,
          CASE WHEN m.enterprise_removal_pending THEN 'REMOVAL_PENDING'
            WHEN NOT m.enterprise_synced AND EXISTS (
              SELECT 1 FROM public.billing_accounts a
              WHERE a.org_id = m.org_id AND a.enterprise_managed
            ) THEN 'SYNCING'
            ELSE 'ACTIVE' END AS status
        FROM public.org_members m
        WHERE m.user_id = ${userId}::uuid
        UNION ALL
        SELECT h.org_id, h.id, NULL, NULL, 'FORMER'
        FROM public.enterprise_membership_history h
        WHERE h.user_id = ${userId}::uuid
          AND NOT EXISTS (SELECT 1 FROM public.org_members m WHERE m.scope_id = h.id)
      )
      SELECT o.id, o.slug, o.name, o.kind, o.status,
        jsonb_agg(jsonb_build_object(
          'member_id', m.member_id, 'role', m.role, 'joined_at', m.joined_at, 'status', m.status
        ) ORDER BY (m.status = 'FORMER'), m.joined_at DESC NULLS LAST, m.member_id) AS memberships,
        coalesce((
          SELECT jsonb_agg(jsonb_build_object(
            'id', ba.id, 'name', ba.name, 'currency', ba.currency,
            'enabled', ba.enabled, 'enterprise_managed', ba.enterprise_managed
          ) ORDER BY ba.name, ba.id)
          FROM public.billing_accounts ba WHERE ba.org_id = o.id
        ), '[]'::jsonb) AS billing_accounts
      FROM memberships m JOIN public.organizations o ON o.id = m.org_id
      GROUP BY o.id
      ORDER BY o.kind, lower(o.name), o.id
    `;
    return c.json({ user, organizations });
  });

  app.patch("/users/:userId", async (c) => {
    const actor = c.get("user");
    const userId = parseUuid(c.req.param("userId"), "userId");
    const body = await parseJsonBody(c, updateUserSchema);
    const updated = await deps.orm.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(88421001)`);
      const [target] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
      if (!target) throw new GatewayError(404, "not_found", "User not found");
      if (target.status === "PENDING_ACTIVATION")
        throw new GatewayError(
          409,
          "activation_required",
          "The customer must activate the account first",
        );
      const hadClientAccess = target.status === "ACTIVE" && !target.isPlatformAdmin;
      const hasClientAccess =
        (body.status ?? target.status) === "ACTIVE" &&
        !(body.is_platform_admin ?? target.isPlatformAdmin);
      if (hadClientAccess && !hasClientAccess) {
        const [lastOwner] = await tx.execute(sql`
          SELECT o.id FROM public.organizations o
          JOIN public.org_members m ON m.org_id = o.id
          WHERE m.user_id = ${userId} AND m.role = 'OWNER'
            AND NOT m.enterprise_removal_pending
            AND EXISTS (SELECT 1 FROM public.billing_accounts WHERE org_id = o.id AND enterprise_managed)
            AND NOT EXISTS (
              SELECT 1 FROM public.org_members other JOIN public.users u ON u.id = other.user_id
              WHERE other.org_id = o.id AND other.user_id <> ${userId} AND other.role = 'OWNER'
                AND u.status = 'ACTIVE' AND NOT u.is_platform_admin
                AND other.enterprise_synced AND NOT other.enterprise_removal_pending
            )
          LIMIT 1
        `);
        if (lastOwner)
          throw new GatewayError(409, "last_owner", "An enterprise must retain an active OWNER");
      }
      const removingAdminPower =
        target.isPlatformAdmin &&
        target.status === "ACTIVE" &&
        (body.is_platform_admin === false || body.status === "SUSPENDED");
      if (removingAdminPower) {
        const activeAdmins = await tx
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.isPlatformAdmin, true), eq(users.status, "ACTIVE")));
        if (activeAdmins.length <= 1) {
          throw new GatewayError(
            400,
            "last_platform_admin",
            "Platform must retain at least one active administrator",
          );
        }
      }
      const [row] = await tx
        .update(users)
        .set({
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(body.is_platform_admin !== undefined
            ? { isPlatformAdmin: body.is_platform_admin }
            : {}),
          updatedAt: sql`now()`,
        })
        .where(eq(users.id, userId))
        .returning({
          id: users.id,
          email: users.email,
          display_name: users.displayName,
          is_platform_admin: users.isPlatformAdmin,
          status: users.status,
        });
      if (
        body.status === "SUSPENDED" ||
        body.is_platform_admin === false ||
        body.is_platform_admin === true
      ) {
        await tx
          .update(sessions)
          .set({ revokedAt: sql`now()` })
          .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
      }
      if (hasClientAccess !== hadClientAccess) {
        await tx.execute(sql`
          UPDATE public.org_members m SET enterprise_synced = false, enterprise_revision = enterprise_revision + 1,
            enterprise_sync_retry_at = NULL
          WHERE m.user_id = ${userId}
            AND EXISTS (SELECT 1 FROM public.billing_accounts a WHERE a.org_id = m.org_id AND a.enterprise_managed)
        `);
      }
      const memberships = await tx.execute(sql`
        SELECT m.scope_id FROM public.org_members m WHERE m.user_id = ${userId}
          AND NOT m.enterprise_synced
          AND EXISTS (SELECT 1 FROM public.billing_accounts a WHERE a.org_id = m.org_id AND a.enterprise_managed)
        ORDER BY m.scope_id
      `);
      return {
        user: row!,
        membershipIds: memberships.map((membership) => String(membership.scope_id)),
      };
    });
    await recordAuditLog(deps.orm, {
      actor,
      action: "admin.user.update",
      targetType: "user",
      targetId: userId,
      metadata: body,
    });
    const results = await Promise.allSettled(
      updated.membershipIds.slice(0, 10).map((id) => syncEnterpriseMember(deps, id)),
    );
    const pending =
      updated.membershipIds.length > results.length ||
      results.some((result) => result.status === "rejected" || !result.value);
    return c.json(
      { ...updated.user, ...(pending ? { enterprise_sync_pending: true } : {}) },
      pending ? 202 : 200,
    );
  });

  app.post("/users/:userId/reset-password", async (c) => {
    const actor = c.get("user");
    const userId = parseUuid(c.req.param("userId"), "userId");
    if (userId === actor.id) {
      throw new GatewayError(
        400,
        "self_modification_forbidden",
        "Use your account settings to change your own password",
      );
    }
    const body = await parseJsonBody(c, resetUserPasswordSchema);
    const [existing] = await deps.orm
      .select({ id: users.id, status: users.status, email: users.email })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!existing) throw new GatewayError(404, "not_found", "User not found");
    if (existing.status === "PENDING_ACTIVATION") {
      throw new GatewayError(
        409,
        "user_pending_activation",
        "Pending user must activate via their invitation link",
      );
    }
    const passwordHash = await deps.loginLimiter.runPasswordWork(() => hashPassword(body.password));
    await deps.orm.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ passwordHash, updatedAt: sql`now()` })
        .where(eq(users.id, userId));
      await tx
        .update(sessions)
        .set({ revokedAt: sql`now()` })
        .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
    });
    await recordAuditLog(deps.orm, {
      actor,
      action: "admin.user.reset_password",
      targetType: "user",
      targetId: userId,
    });
    return c.json({ ok: true, id: userId });
  });

  app.patch("/orgs/:orgId", async (c) => {
    const actor = c.get("user");
    const orgId = parseUuid(c.req.param("orgId"), "orgId");
    const body = await parseJsonBody(c, updateOrgStatusSchema);
    const { inferenceRevision, inferenceSyncedRevision, inferenceTargetStatus, ...organization } =
      await deps.sync.admission.changeOrganizationStatus(orgId, body.status);
    const pending = inferenceRevision !== inferenceSyncedRevision;
    await recordAuditLog(deps.orm, {
      actor,
      orgId,
      action: "admin.org.update",
      targetType: "organization",
      targetId: orgId,
      metadata: {
        status: body.status,
        inference_revision: inferenceRevision,
        inference_sync_pending: pending,
      },
    });
    return c.json(
      {
        ...organization,
        requested_status: inferenceTargetStatus,
        inference_revision: inferenceRevision,
        inference_sync_pending: pending,
      },
      pending ? 202 : 200,
    );
  });

  app.get("/sync/organizations", async (c) => {
    const [row] = await deps.orm
      .select({ pending: count() })
      .from(organizations)
      .where(lt(organizations.inferenceSyncedRevision, organizations.inferenceRevision));
    return c.json({ pending: row?.pending ?? 0 });
  });

  app.get("/sync/catalog", async (c) => {
    const catalog = await deps.sync.refreshInventory(true);
    const [localChannels, localRoutes] = await Promise.all([
      deps.orm.$count(channels),
      deps.orm.$count(routes),
    ]);
    return c.json({
      ...catalog,
      local: { channels: localChannels, routes: localRoutes },
    });
  });

  app.get("/sync/pending", async (c) => {
    const entityType = c.req.query("entity_type")?.trim() as PendingSyncEntityType | undefined;
    const rawStatus = c.req.query("sync_status")?.trim();
    const syncStatus =
      rawStatus === "PENDING" || rawStatus === "FAILED" || rawStatus === "CONFLICT"
        ? rawStatus
        : undefined;
    const hasPaging = c.req.query("limit") !== undefined || c.req.query("offset") !== undefined;
    const paging = hasPaging ? parseLimitOffset(c, 50, 200) : undefined;
    return c.json(
      await listPendingSyncItems(deps.orm, {
        ...(entityType ? { entityType } : {}),
        ...(syncStatus ? { syncStatus } : {}),
        ...(paging ? { limit: paging.limit, offset: paging.offset } : {}),
      }),
    );
  });

  app.get("/billing-accounts", async (c) => {
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    const search = c.req.query("search")?.trim();
    const currency = c.req.query("currency")?.trim().toUpperCase();
    const enabled = c.req.query("enabled")?.trim();
    const frozen = c.req.query("frozen")?.trim();
    const hasDebt = c.req.query("has_debt")?.trim();
    const kind = c.req.query("kind")?.trim();
    const enterpriseManaged = c.req.query("enterprise_managed")?.trim();
    const conds: DrizzleSQL[] = [];
    if (search) {
      conds.push(
        or(
          ilike(billingAccounts.name, `%${search}%`),
          ilike(organizations.name, `%${search}%`),
          sql`${billingAccounts.id}::text ILIKE ${`%${search}%`}`,
        )!,
      );
    }
    if (currency) conds.push(eq(billingAccounts.currency, currency));
    if (enabled === "true" || enabled === "false") {
      conds.push(eq(billingAccounts.enabled, enabled === "true"));
    }
    if (kind === "ENTERPRISE" || kind === "PERSONAL") {
      conds.push(eq(organizations.kind, kind));
    }
    if (enterpriseManaged === "true" || enterpriseManaged === "false") {
      conds.push(eq(billingAccounts.enterpriseManaged, enterpriseManaged === "true"));
    }
    const where = conds.length > 0 ? and(...conds) : undefined;
    const needsWalletFilter =
      frozen === "true" || frozen === "false" || hasDebt === "true" || hasDebt === "false";

    const baseSelect = {
      ...getTableColumns(billingAccounts),
      org_name: organizations.name,
      org_kind: organizations.kind,
      active_key_count: sql<number>`(SELECT count(*)::int FROM public.api_key_records ak WHERE ak.billing_account_id = "billing_accounts"."id" AND ak.revoked_at IS NULL AND ak.enabled = true)`,
    };

    const [rows, countRows] = needsWalletFilter
      ? [
          await deps.orm
            .select(baseSelect)
            .from(billingAccounts)
            .innerJoin(organizations, eq(organizations.id, billingAccounts.orgId))
            .where(where)
            .orderBy(
              desc(billingAccounts.enterpriseManaged),
              desc(billingAccounts.createdAt),
              billingAccounts.id,
            ),
          [],
        ]
      : await Promise.all([
          deps.orm
            .select(baseSelect)
            .from(billingAccounts)
            .innerJoin(organizations, eq(organizations.id, billingAccounts.orgId))
            .where(where)
            .orderBy(
              desc(billingAccounts.enterpriseManaged),
              desc(billingAccounts.createdAt),
              billingAccounts.id,
            )
            .limit(limit)
            .offset(offset),
          deps.orm
            .select({ total: sql<number>`count(*)::int` })
            .from(billingAccounts)
            .innerJoin(organizations, eq(organizations.id, billingAccounts.orgId))
            .where(where),
        ]);

    const gatewayIds = rows.map((row) => row.gatewayBillingAccountId);
    const walletsByKey =
      gatewayIds.length > 0
        ? await deps.gateway.ext.queryWallets(gatewayIds).catch(() => null)
        : new Map();
    if (needsWalletFilter && walletsByKey === null) {
      throw new GatewayError(
        503,
        "wallet_summary_unavailable",
        "Wallet filter requires live gateway wallet summaries",
      );
    }

    const enriched = rows.map((row) => {
      const wallet = walletsByKey?.get(`${row.gatewayBillingAccountId}:${row.currency}`) ?? null;
      return {
        ...row,
        wallet: wallet
          ? {
              available_atoms: wallet.available_atoms,
              reserved_atoms: wallet.reserved_atoms,
              spent_atoms: wallet.spent_atoms,
              debt_atoms: wallet.debt_atoms,
              credit_limit_atoms: wallet.credit_limit_atoms,
              manual_frozen: wallet.manual_frozen,
              evidence_disputed: wallet.evidence_disputed,
              freeze_reason: wallet.freeze_reason,
            }
          : null,
      };
    });

    if (!needsWalletFilter) {
      return c.json({
        items: enriched,
        total: Number(countRows[0]?.total ?? 0),
        limit,
        offset,
        wallet_summary_available: walletsByKey !== null,
      });
    }

    const filtered = enriched.filter((row) => {
      const isFrozen = Boolean(
        row.wallet?.manual_frozen || row.wallet?.evidence_disputed || row.wallet?.freeze_reason,
      );
      const isIndebted = Boolean(row.wallet && BigInt(row.wallet.debt_atoms) > 0n);
      if (frozen === "true" && !isFrozen) return false;
      if (frozen === "false" && isFrozen) return false;
      if (hasDebt === "true" && !isIndebted) return false;
      if (hasDebt === "false" && isIndebted) return false;
      return true;
    });
    return c.json({
      items: filtered.slice(offset, offset + limit),
      total: filtered.length,
      limit,
      offset,
      wallet_summary_available: true,
    });
  });

  app.patch("/billing-accounts/:billingAccountId", async (c) => {
    const actor = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const body = await parseJsonBody(c, adminUpdateBillingAccountSchema);
    const [existing] = await deps.orm
      .select()
      .from(billingAccounts)
      .where(eq(billingAccounts.id, billingAccountId))
      .limit(1);
    if (!existing) throw new GatewayError(404, "not_found", "Billing account not found");
    const touchesGateway =
      body.name !== undefined ||
      body.rpm !== undefined ||
      body.tpm !== undefined ||
      body.concurrency !== undefined ||
      body.enabled !== undefined ||
      body.customer_group_id !== undefined;
    const [updated] = await deps.orm
      .update(billingAccounts)
      .set({
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.rpm !== undefined ? { rpm: body.rpm } : {}),
        ...(body.tpm !== undefined ? { tpm: body.tpm } : {}),
        ...(body.concurrency !== undefined ? { concurrency: body.concurrency } : {}),
        ...(body.customer_group_id !== undefined
          ? { customerGroupId: body.customer_group_id }
          : {}),
        ...(body.developer_key_spend_limit_atoms !== undefined
          ? { developerKeySpendLimitAtoms: body.developer_key_spend_limit_atoms }
          : {}),
        ...(body.developer_max_active_keys !== undefined
          ? { developerMaxActiveKeys: body.developer_max_active_keys }
          : {}),
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        ...(touchesGateway
          ? { desiredRevision: sql`${billingAccounts.desiredRevision} + 1`, syncStatus: "PENDING" }
          : {}),
        updatedAt: sql`now()`,
      })
      .where(eq(billingAccounts.id, billingAccountId))
      .returning();
    const synced =
      touchesGateway && updated!.gatewaySynced
        ? await deps.sync.admission.ensureBillingAccountSynced(billingAccountId)
        : updated!;
    await recordAuditLog(deps.orm, {
      actor,
      orgId: existing.orgId,
      action: "admin.billing_account.update",
      targetType: "billing_account",
      targetId: billingAccountId,
      metadata: body,
    });
    return c.json(synced);
  });

  return app;
}
