import { Hono } from "hono";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { GatewayError } from "@gateway/contracts";
import { SERVICE_POINTS } from "@gateway/kernel";
import { openPersonalPointsAccount } from "../personal-billing-accounts.ts";
import { syncEnterpriseMember } from "../enterprise-members.ts";
import { cancelInvitationMail, queueInvitationMail, requireMail } from "../mail.ts";
import {
  defaultBillingAccountId,
  generateOpaqueToken,
  recordAuditLog,
  requireOrgMember,
  requireBillingAccountAccess,
  sha256Hex,
} from "../auth.ts";
import {
  organizations,
  orgInvitations,
  orgMembers,
  billingAccounts,
  users,
  createConsoleDrizzle,
  type ConsoleDrizzle,
  type OrgRole,
} from "../db/schema.ts";
import {
  nonNegativeAtomsSchema,
  parseJsonBody,
  parseLimitOffset,
  parseUuid,
  requireClientAuth,
  sanitizeBillingAccountForClient,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

const updateOrgSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

function inviteDetails(name: string, role: string) {
  return `Enterprise: ${name.replace(/\s+/gu, " ").replace(/\p{Cc}/gu, "")}\nRole: ${role}`;
}

const inviteMemberSchema = z
  .object({
    email: z.email().max(200),
    role: z.enum(["ADMIN", "FINANCE", "DEVELOPER", "VIEWER"]),
  })
  .strict();

const updateMemberRoleSchema = z
  .object({
    role: z.enum(["OWNER", "ADMIN", "FINANCE", "DEVELOPER", "VIEWER"]),
  })
  .strict();

const updateBillingAccountSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    developer_key_spend_limit_atoms: nonNegativeAtomsSchema.nullable().optional(),
    developer_max_active_keys: z.number().int().min(1).max(1000).nullable().optional(),
  })
  .strict();

type Tx = Parameters<Parameters<ConsoleDrizzle["transaction"]>[0]>[0];

async function otherActiveOwners(tx: Tx, orgId: string, targetUserId: string) {
  return tx
    .select({ userId: orgMembers.userId })
    .from(orgMembers)
    .innerJoin(users, eq(users.id, orgMembers.userId))
    .where(
      and(
        eq(orgMembers.orgId, orgId),
        eq(orgMembers.role, "OWNER"),
        eq(users.status, "ACTIVE"),
        eq(users.isPlatformAdmin, false),
        eq(orgMembers.enterpriseRemovalPending, false),
        sql`${orgMembers.userId} <> ${targetUserId}`,
        sql`(${orgMembers.enterpriseSynced} OR NOT EXISTS (
        SELECT 1 FROM public.billing_accounts WHERE org_id = ${orgId} AND enterprise_managed
      ))`,
      ),
    );
}

async function lockManagedMember(tx: Tx, orgId: string, callerId: string, memberId: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(88421001)`);
  const org = await requireOrgMember(tx, callerId, orgId, ["OWNER", "ADMIN"]);
  const [target] = await tx
    .select()
    .from(orgMembers)
    .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.scopeId, memberId)))
    .for("update");
  return { org, target };
}

export function createOrgAndBillingAccountRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  const auth = requireClientAuth(deps);
  app.use("/orgs", auth);
  app.use("/orgs/*", auth);
  app.use("/invitations/*", auth);
  app.use("/billing-accounts/*", auth);

  app.get("/orgs", async (c) => {
    const user = c.get("user");
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    const rows = await deps.orm
      .select({
        id: organizations.id,
        slug: organizations.slug,
        name: organizations.name,
        kind: organizations.kind,
        status: organizations.status,
        role: orgMembers.role,
        default_billing_account_id: defaultBillingAccountId,
        created_at: organizations.createdAt,
      })
      .from(orgMembers)
      .innerJoin(organizations, eq(organizations.id, orgMembers.orgId))
      .where(
        and(
          eq(orgMembers.userId, user.id),
          sql`(
        NOT EXISTS (SELECT 1 FROM public.billing_accounts WHERE org_id = ${orgMembers.orgId} AND enterprise_managed)
        OR (${orgMembers.enterpriseSynced} AND NOT ${orgMembers.enterpriseRemovalPending})
      )`,
        ),
      )
      .orderBy(desc(organizations.createdAt))
      .limit(limit)
      .offset(offset);
    return c.json({ items: rows, limit, offset });
  });

  app.get("/orgs/:orgId", async (c) => {
    const user = c.get("user");
    const orgId = parseUuid(c.req.param("orgId"), "orgId");
    const { role } = await requireOrgMember(deps.orm, user.id, orgId);
    const [org] = await deps.orm
      .select({
        id: organizations.id,
        slug: organizations.slug,
        name: organizations.name,
        kind: organizations.kind,
        status: organizations.status,
        default_billing_account_id: defaultBillingAccountId,
        created_at: organizations.createdAt,
        updated_at: organizations.updatedAt,
      })
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .limit(1);
    if (!org) throw new GatewayError(404, "not_found", "Organization not found");
    return c.json({ ...org, role });
  });

  app.patch("/orgs/:orgId", async (c) => {
    const user = c.get("user");
    const orgId = parseUuid(c.req.param("orgId"), "orgId");
    const { role } = await requireOrgMember(deps.orm, user.id, orgId, ["OWNER", "ADMIN"]);
    const body = await parseJsonBody(c, updateOrgSchema);
    const [updated] = await deps.orm
      .update(organizations)
      .set({
        ...(body.name !== undefined ? { name: body.name } : {}),
        updatedAt: sql`now()`,
      })
      .where(eq(organizations.id, orgId))
      .returning({
        id: organizations.id,
        slug: organizations.slug,
        name: organizations.name,
        kind: organizations.kind,
        status: organizations.status,
        created_at: organizations.createdAt,
        updated_at: organizations.updatedAt,
      });
    await recordAuditLog(deps.orm, {
      actor: user,
      orgId,
      action: "org.update",
      targetType: "organization",
      targetId: orgId,
    });
    return c.json({ ...updated, role });
  });

  app.get("/orgs/:orgId/members", async (c) => {
    const user = c.get("user");
    const orgId = parseUuid(c.req.param("orgId"), "orgId");
    const membership = await requireOrgMember(deps.orm, user.id, orgId);
    const rows = await deps.orm
      .select({
        user_id: users.id,
        member_id: orgMembers.scopeId,
        email: users.email,
        display_name: users.displayName,
        role: orgMembers.role,
        joined_at: orgMembers.createdAt,
        membership_active: sql<boolean>`${users.status} = 'ACTIVE' AND NOT ${users.isPlatformAdmin} AND (
          ${!membership.enterpriseManaged} OR (${orgMembers.enterpriseSynced} AND NOT ${orgMembers.enterpriseRemovalPending})
        )`,
      })
      .from(orgMembers)
      .innerJoin(users, eq(users.id, orgMembers.userId))
      .where(eq(orgMembers.orgId, orgId));
    return c.json({ items: rows });
  });

  app.get("/orgs/:orgId/invitations", async (c) => {
    const user = c.get("user");
    const orgId = parseUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.orm, user.id, orgId, ["OWNER", "ADMIN"]);
    const items = await deps.orm
      .select({
        id: orgInvitations.id,
        org_id: orgInvitations.orgId,
        email: orgInvitations.email,
        role: orgInvitations.role,
        status: sql<string>`CASE WHEN ${orgInvitations.status} = 'PENDING' AND ${orgInvitations.expiresAt} <= clock_timestamp()
          THEN 'EXPIRED' ELSE ${orgInvitations.status} END`,
        delivery_status: sql<string | null>`(
          SELECT CASE WHEN j.sent_at IS NOT NULL THEN 'SENT' WHEN j.ciphertext IS NOT NULL
            THEN 'PENDING' ELSE 'FAILED' END
          FROM public.console_mail_jobs j WHERE j.kind = 'MEMBER_INVITATION' AND j.resource_id = ${orgInvitations.id}
          ORDER BY j.created_at DESC LIMIT 1
        )`,
        expires_at: orgInvitations.expiresAt,
        created_at: orgInvitations.createdAt,
      })
      .from(orgInvitations)
      .where(eq(orgInvitations.orgId, orgId))
      .orderBy(desc(orgInvitations.createdAt));
    return c.json({ items });
  });

  app.post("/orgs/:orgId/invitations", async (c) => {
    const user = c.get("user");
    const orgId = parseUuid(c.req.param("orgId"), "orgId");
    const {
      role: callerRole,
      orgKind,
      enterpriseManaged,
    } = await requireOrgMember(deps.orm, user.id, orgId, ["OWNER", "ADMIN"]);
    if (orgKind !== "ENTERPRISE") {
      throw new GatewayError(
        400,
        "invalid_org_kind",
        "Only enterprise organizations support members",
      );
    }
    const body = await parseJsonBody(c, inviteMemberSchema);
    const email = body.email.trim().toLowerCase();
    if (
      callerRole === "ADMIN" &&
      (body.role === "ADMIN" || (enterpriseManaged && body.role === "FINANCE"))
    ) {
      throw new GatewayError(403, "forbidden", "Only an OWNER can invite members to this role");
    }
    const existingMember = await deps.orm
      .select({ userId: orgMembers.userId })
      .from(orgMembers)
      .innerJoin(users, eq(users.id, orgMembers.userId))
      .where(and(eq(orgMembers.orgId, orgId), eq(users.email, email)))
      .limit(1);
    if (existingMember.length > 0) {
      throw new GatewayError(
        409,
        "already_member",
        "User is already a member of this organization",
      );
    }
    const rawToken = generateOpaqueToken("stg_inv_");
    const inviteId = crypto.randomUUID();
    const mail = enterpriseManaged ? requireMail(deps.config) : undefined;
    const expiresAt = await deps.db.begin(async (connection) => {
      const tx = createConsoleDrizzle(connection);
      await tx
        .update(orgInvitations)
        .set({ status: "EXPIRED" })
        .where(
          and(
            eq(orgInvitations.orgId, orgId),
            sql`lower(${orgInvitations.email}) = ${email}`,
            eq(orgInvitations.status, "PENDING"),
            sql`${orgInvitations.expiresAt} <= now()`,
          ),
        );
      const [invitation] = await tx
        .insert(orgInvitations)
        .values({
          id: inviteId,
          orgId,
          email,
          role: body.role,
          tokenHash: sha256Hex(rawToken),
          invitedBy: user.id,
          status: "PENDING",
          expiresAt: sql`clock_timestamp() + interval '7 days'`,
        })
        .returning({ expiresAt: orgInvitations.expiresAt });
      const expiresAt = invitation!.expiresAt;
      if (mail) {
        const [organization] = await tx
          .select({ name: organizations.name })
          .from(organizations)
          .where(eq(organizations.id, orgId));
        await queueInvitationMail(connection, mail, {
          kind: "MEMBER_INVITATION",
          id: inviteId,
          email,
          expiresAt,
          token: rawToken,
          details: inviteDetails(organization?.name ?? "", body.role),
          enterpriseId: orgId,
        });
      }
      await recordAuditLog(tx, {
        actor: user,
        orgId,
        action: "org.invite",
        targetType: "invitation",
        targetId: inviteId,
        metadata: { email, role: body.role },
      });
      return expiresAt;
    });
    return c.json(
      {
        id: inviteId,
        org_id: orgId,
        email,
        role: body.role,
        ...(mail
          ? { delivery_status: "PENDING" }
          : { token: rawToken, invitation_token: rawToken }),
        expires_at: expiresAt.toISOString(),
      },
      201,
    );
  });

  app.delete("/orgs/:orgId/invitations/:invitationId", async (c) => {
    const user = c.get("user");
    const orgId = parseUuid(c.req.param("orgId"), "orgId");
    const invitationId = parseUuid(c.req.param("invitationId"), "invitationId");
    await requireOrgMember(deps.orm, user.id, orgId, ["OWNER", "ADMIN"]);
    await deps.db.begin(async (tx) => {
      const [updated] = await tx`
        UPDATE public.org_invitations SET status = 'REVOKED'
        WHERE id = ${invitationId} AND org_id = ${orgId} AND status = 'PENDING' RETURNING id
      `;
      if (!updated) throw new GatewayError(404, "not_found", "Pending invitation not found");
      await cancelInvitationMail(tx, invitationId, "MEMBER_INVITATION");
      await recordAuditLog(createConsoleDrizzle(tx), {
        actor: user,
        orgId,
        action: "org.invitation_revoke",
        targetType: "invitation",
        targetId: invitationId,
      });
    });
    return c.json({ ok: true, id: invitationId });
  });

  app.post("/orgs/:orgId/invitations/:invitationId/resend", async (c) => {
    const actor = c.get("user");
    const orgId = parseUuid(c.req.param("orgId"), "orgId");
    const id = parseUuid(c.req.param("invitationId"), "invitationId");
    const { role, enterpriseManaged } = await requireOrgMember(deps.orm, actor.id, orgId, [
      "OWNER",
      "ADMIN",
    ]);
    const mail = enterpriseManaged ? requireMail(deps.config) : deps.config.mail;
    const token = generateOpaqueToken("stg_inv_");
    const result = await deps.db.begin(async (tx) => {
      const [invitation] = await tx<
        { email: string; role: string; expires_at: Date; name: string }[]
      >`
        UPDATE public.org_invitations AS i SET status = 'PENDING', token_hash = ${sha256Hex(token)},
          expires_at = clock_timestamp() + interval '7 days'
        FROM public.organizations o
        WHERE i.id = ${id} AND i.org_id = ${orgId} AND o.id = i.org_id
          AND i.status IN ('PENDING', 'EXPIRED')
          AND (${role} = 'OWNER' OR (i.role <> 'ADMIN' AND (NOT ${enterpriseManaged} OR i.role <> 'FINANCE')))
          AND NOT EXISTS (
            SELECT 1 FROM public.org_members m JOIN public.users u ON u.id = m.user_id
            WHERE m.org_id = i.org_id AND u.email = i.email
          )
        RETURNING i.email, i.role, i.expires_at, o.name
      `;
      if (!invitation) throw new GatewayError(404, "not_found", "Pending invitation not found");
      await cancelInvitationMail(tx, id, "MEMBER_INVITATION");
      if (mail) {
        await queueInvitationMail(tx, mail, {
          kind: "MEMBER_INVITATION",
          id,
          email: invitation.email,
          expiresAt: invitation.expires_at,
          token,
          details: inviteDetails(invitation.name, invitation.role),
          enterpriseId: orgId,
        });
      }
      await recordAuditLog(createConsoleDrizzle(tx), {
        actor,
        orgId,
        action: "org.invitation_resend",
        targetType: "invitation",
        targetId: id,
      });
      return invitation;
    });
    return c.json({
      id,
      email: result.email,
      role: result.role,
      expires_at: result.expires_at,
      ...(mail ? { delivery_status: "PENDING" } : { token, invitation_token: token }),
    });
  });

  app.post("/invitations/:token/accept", async (c) => {
    const user = c.get("user");
    const rawToken = c.req.param("token");
    const hash = sha256Hex(rawToken);

    const outcome = await deps.orm.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(88421001)`);
      const [inv] = await tx
        .select()
        .from(orgInvitations)
        .where(eq(orgInvitations.tokenHash, hash))
        .for("update");
      if (!inv || (inv.status !== "PENDING" && !inv.acceptedScopeId)) {
        throw new GatewayError(404, "not_found", "Invitation not found or already used");
      }
      if (inv.email.toLowerCase() !== user.email.toLowerCase()) {
        throw new GatewayError(
          403,
          "forbidden",
          "Invitation email does not match authenticated user",
        );
      }
      if (inv.acceptedScopeId) {
        return {
          expired: false as const,
          orgId: inv.orgId,
          role: inv.role,
          scopeId: inv.acceptedScopeId,
          managed: true,
          replayed: true,
        };
      }
      const [expiration] = await tx.execute(sql`
        SELECT expires_at <= clock_timestamp() AS expired FROM public.org_invitations WHERE id = ${inv.id}
      `);
      if (expiration?.expired) {
        await tx
          .update(orgInvitations)
          .set({ status: "EXPIRED" })
          .where(eq(orgInvitations.id, inv.id));
        return { expired: true as const };
      }
      const [org] = await tx
        .select({
          status: organizations.status,
          inferenceReady: sql<boolean>`${organizations.inferenceRevision} = ${organizations.inferenceSyncedRevision}`,
          enterpriseManaged: sql<boolean>`EXISTS (
            SELECT 1 FROM public.billing_accounts WHERE org_id = ${inv.orgId} AND enterprise_managed
          )`,
        })
        .from(organizations)
        .where(eq(organizations.id, inv.orgId))
        .limit(1);
      if (!org || org.status !== "ACTIVE" || !org.inferenceReady) {
        throw new GatewayError(403, "org_suspended", "Organization is suspended");
      }
      const existing = await tx
        .select({ role: orgMembers.role })
        .from(orgMembers)
        .where(and(eq(orgMembers.orgId, inv.orgId), eq(orgMembers.userId, user.id)))
        .limit(1);
      if (existing.length > 0) {
        throw new GatewayError(409, "already_member", "Already a member of this organization");
      }
      const [member] = await tx
        .insert(orgMembers)
        .values({
          orgId: inv.orgId,
          userId: user.id,
          role: inv.role,
        })
        .returning({ scopeId: orgMembers.scopeId });
      await tx
        .update(orgInvitations)
        .set({
          status: "ACCEPTED",
          acceptedScopeId: org.enterpriseManaged ? member!.scopeId : null,
        })
        .where(eq(orgInvitations.id, inv.id));
      return {
        expired: false as const,
        orgId: inv.orgId,
        role: inv.role,
        scopeId: member!.scopeId,
        managed: org.enterpriseManaged,
        replayed: false,
      };
    });

    if (outcome.expired) {
      throw new GatewayError(410, "invitation_expired", "Invitation has expired");
    }

    if (!outcome.replayed) {
      await recordAuditLog(deps.orm, {
        actor: user,
        orgId: outcome.orgId,
        action: "org.invitation_accept",
        targetType: "organization",
        targetId: outcome.orgId,
        metadata: { role: outcome.role },
      });
    }
    let status;
    if (outcome.managed) {
      const readStatus = async () => {
        const [member] = await deps.orm
          .select()
          .from(orgMembers)
          .where(and(eq(orgMembers.scopeId, outcome.scopeId), eq(orgMembers.userId, user.id)));
        if (!member) return "REMOVED";
        if (member.enterpriseRemovalPending) return "REMOVING";
        return member.enterpriseSynced ? "ACTIVE" : "SYNCING";
      };
      status = await readStatus();
      if (status === "SYNCING") {
        await syncEnterpriseMember(deps, outcome.scopeId).catch(() => false);
        status = await readStatus();
      }
    }
    return c.json(
      {
        ok: true,
        org_id: outcome.orgId,
        role: outcome.role,
        member_id: outcome.scopeId,
        ...(status ? { status } : {}),
      },
      status === "SYNCING" || status === "REMOVING" ? 202 : 200,
    );
  });

  app.patch("/orgs/:orgId/members/:memberId", async (c) => {
    const user = c.get("user");
    const orgId = parseUuid(c.req.param("orgId"), "orgId");
    const memberId = parseUuid(c.req.param("memberId"), "memberId");
    const body = await parseJsonBody(c, updateMemberRoleSchema);

    const { prevRole, targetUserId } = await deps.orm.transaction(async (tx) => {
      const { org, target } = await lockManagedMember(tx, orgId, user.id, memberId);
      if (!target) throw new GatewayError(404, "not_found", "Member not found");
      const targetUserId = target.userId;
      if (target.enterpriseRemovalPending)
        throw new GatewayError(409, "member_not_active", "Membership is being removed");

      if (
        org.role !== "OWNER" &&
        (target.role === "OWNER" ||
          target.role === "ADMIN" ||
          body.role === "OWNER" ||
          body.role === "ADMIN" ||
          (org.enterpriseManaged && (body.role === "FINANCE" || target.role === "FINANCE")))
      ) {
        throw new GatewayError(403, "forbidden", "Only an OWNER can manage this role");
      }
      if (target.role === "OWNER" && body.role !== "OWNER") {
        const otherOwners = await otherActiveOwners(tx, orgId, targetUserId);
        if (otherOwners.length === 0) {
          throw new GatewayError(400, "last_owner", "Organization must retain at least one OWNER");
        }
        await tx
          .update(organizations)
          .set({ ownerUserId: otherOwners[0]!.userId, updatedAt: sql`now()` })
          .where(and(eq(organizations.id, orgId), eq(organizations.ownerUserId, targetUserId)));
      }
      await tx
        .update(orgMembers)
        .set({ role: body.role as OrgRole })
        .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, targetUserId)));
      return { prevRole: target.role, targetUserId };
    });

    await recordAuditLog(deps.orm, {
      actor: user,
      orgId,
      action: "org.member_role_update",
      targetType: "org_member",
      targetId: targetUserId,
      metadata: { from: prevRole, to: body.role },
    });
    return c.json({ org_id: orgId, member_id: memberId, user_id: targetUserId, role: body.role });
  });

  app.delete("/orgs/:orgId/members/:memberId", async (c) => {
    const user = c.get("user");
    const orgId = parseUuid(c.req.param("orgId"), "orgId");
    const memberId = parseUuid(c.req.param("memberId"), "memberId");
    const membership = await deps.orm.transaction(async (tx) => {
      const { org, target } = await lockManagedMember(tx, orgId, user.id, memberId);
      if (!target) {
        const [historical] = await tx.execute(sql`
          SELECT 1 FROM public.enterprise_membership_history WHERE org_id = ${orgId} AND id = ${memberId}
        `);
        if (historical) return null;
        throw new GatewayError(404, "not_found", "Member not found");
      }
      const targetUserId = target.userId;
      if (
        org.role !== "OWNER" &&
        (target.role === "OWNER" ||
          target.role === "ADMIN" ||
          (org.enterpriseManaged && target.role === "FINANCE"))
      ) {
        throw new GatewayError(
          403,
          "forbidden",
          "Only an OWNER can remove a member with this role",
        );
      }
      if (target.role === "OWNER") {
        const otherOwners = await otherActiveOwners(tx, orgId, targetUserId);
        if (otherOwners.length === 0) {
          throw new GatewayError(400, "last_owner", "Cannot remove the last OWNER");
        }
        await tx
          .update(organizations)
          .set({ ownerUserId: otherOwners[0]!.userId, updatedAt: sql`now()` })
          .where(and(eq(organizations.id, orgId), eq(organizations.ownerUserId, targetUserId)));
      }
      if (org.enterpriseManaged) {
        await tx
          .update(orgMembers)
          .set({
            enterpriseRemovalPending: true,
            enterpriseSyncRetryAt: null,
            enterpriseRevision: target.enterpriseRemovalPending
              ? target.enterpriseRevision
              : sql`${orgMembers.enterpriseRevision} + 1`,
          })
          .where(eq(orgMembers.scopeId, target.scopeId));
      } else {
        await tx.delete(orgMembers).where(eq(orgMembers.scopeId, target.scopeId));
      }
      return { ...target, managed: org.enterpriseManaged };
    });

    if (!membership) return c.json({ ok: true, member_id: memberId, status: "REMOVED" });
    await recordAuditLog(deps.orm, {
      actor: user,
      orgId,
      action: "org.member_remove",
      targetType: "org_member",
      targetId: membership.userId,
    });
    const complete =
      !membership.managed ||
      (await syncEnterpriseMember(deps, membership.scopeId).catch(() => false));
    return c.json(
      { ok: true, member_id: memberId, status: complete ? "REMOVED" : "REMOVING" },
      complete ? 200 : 202,
    );
  });

  app.get("/orgs/:orgId/billing-accounts", async (c) => {
    const user = c.get("user");
    const orgId = parseUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.orm, user.id, orgId);
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    const items = await deps.orm
      .select()
      .from(billingAccounts)
      .where(eq(billingAccounts.orgId, orgId))
      .orderBy(asc(billingAccounts.createdAt), asc(billingAccounts.id))
      .limit(limit)
      .offset(offset);
    return c.json({ items: items.map(sanitizeBillingAccountForClient), limit, offset });
  });

  app.post("/orgs/:orgId/billing-accounts", async (c) => {
    const actor = c.get("user");
    const orgId = parseUuid(c.req.param("orgId"), "orgId");
    const { orgKind } = await requireOrgMember(deps.orm, actor.id, orgId);
    if (orgKind !== "PERSONAL") {
      throw new GatewayError(404, "not_found", "Personal workspace not found");
    }
    await parseJsonBody(c, z.strictObject({ currency: z.literal(SERVICE_POINTS) }));
    if (deps.config.selfServiceBillingUnit !== SERVICE_POINTS) {
      throw new GatewayError(409, "points_unavailable", "Points accounts are not open for sign-up");
    }
    const result = await openPersonalPointsAccount(deps.orm, actor, orgId);
    return c.json(sanitizeBillingAccountForClient(result.account), result.created ? 201 : 200);
  });

  app.get("/billing-accounts/:billingAccountId", async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { billingAccount, role } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
    );
    return c.json({ ...sanitizeBillingAccountForClient(billingAccount), role });
  });

  app.patch("/billing-accounts/:billingAccountId", async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { billingAccount, role } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
      ["OWNER", "ADMIN", "FINANCE"],
    );
    const body = await parseJsonBody(c, updateBillingAccountSchema);
    if (role === "FINANCE" && body.name !== undefined) {
      throw new GatewayError(403, "forbidden", "FINANCE role can only update developer key limits");
    }
    const touchesGateway = body.name !== undefined;
    const [updated] = await deps.orm
      .update(billingAccounts)
      .set({
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.developer_key_spend_limit_atoms !== undefined
          ? { developerKeySpendLimitAtoms: body.developer_key_spend_limit_atoms }
          : {}),
        ...(body.developer_max_active_keys !== undefined
          ? { developerMaxActiveKeys: body.developer_max_active_keys }
          : {}),
        ...(touchesGateway
          ? { desiredRevision: sql`${billingAccounts.desiredRevision} + 1`, syncStatus: "PENDING" }
          : {}),
        updatedAt: sql`now()`,
      })
      .where(eq(billingAccounts.id, billingAccountId))
      .returning();

    const finalBillingAccount =
      touchesGateway && updated!.gatewaySynced
        ? await deps.sync.admission.ensureBillingAccountSynced(billingAccountId)
        : updated!;

    await recordAuditLog(deps.orm, {
      actor: user,
      orgId: billingAccount.orgId,
      action: "billing_account.update",
      targetType: "billing_account",
      targetId: billingAccountId,
    });
    return c.json(sanitizeBillingAccountForClient(finalBillingAccount));
  });

  return app;
}
