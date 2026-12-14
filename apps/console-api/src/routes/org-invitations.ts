import type { Hono } from "hono";
import { and, desc, eq, ilike, or, sql, type SQL as DrizzleSQL } from "drizzle-orm";
import { z } from "zod";
import { GatewayError } from "@gateway/contracts";
import { cancelInvitationMail, queueInvitationMail, requireMail } from "../mail.ts";
import { generateOpaqueToken, recordAuditLog, requireOrgMember, sha256Hex } from "../auth.ts";
import {
  organizations,
  orgInvitations,
  orgMembers,
  users,
  createConsoleDrizzle,
} from "../db/schema.ts";
import {
  parseJsonBody,
  parseLimitOffset,
  parseUuid,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

function inviteDetails(name: string, role: string) {
  return `Enterprise: ${name.replace(/\s+/gu, " ").replace(/\p{Cc}/gu, "")}\nRole: ${role}`;
}

const inviteMemberSchema = z
  .object({
    email: z.email().max(200),
    role: z.enum(["ADMIN", "FINANCE", "DEVELOPER", "VIEWER"]),
  })
  .strict();

export function registerOrgInvitationRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps) {
  app.get("/orgs/:orgId/invitations", async (c) => {
    const user = c.get("user");
    const orgId = parseUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.orm, user.id, orgId, ["OWNER", "ADMIN"]);
    const statusFilter = c.req.query("status")?.trim();
    const search = c.req.query("search")?.trim();
    const hasPaging = c.req.query("limit") !== undefined || c.req.query("offset") !== undefined;
    const { limit, offset } = hasPaging ? parseLimitOffset(c, 50, 200) : { limit: 1000, offset: 0 };
    const effectiveStatus = sql<string>`CASE WHEN ${orgInvitations.status} = 'PENDING' AND ${orgInvitations.expiresAt} <= clock_timestamp()
      THEN 'EXPIRED' ELSE ${orgInvitations.status} END`;
    const conds: DrizzleSQL[] = [eq(orgInvitations.orgId, orgId)];
    if (search) {
      conds.push(ilike(orgInvitations.email, `%${search}%`));
    }
    if (statusFilter === "PENDING") {
      conds.push(
        and(
          eq(orgInvitations.status, "PENDING"),
          sql`${orgInvitations.expiresAt} > clock_timestamp()`,
        )!,
      );
    } else if (statusFilter === "EXPIRED") {
      conds.push(
        or(
          eq(orgInvitations.status, "EXPIRED"),
          and(
            eq(orgInvitations.status, "PENDING"),
            sql`${orgInvitations.expiresAt} <= clock_timestamp()`,
          ),
        )!,
      );
    } else if (statusFilter === "ACCEPTED" || statusFilter === "REVOKED") {
      conds.push(eq(orgInvitations.status, statusFilter));
    }
    const where = and(...conds);
    const [items, countRows] = await Promise.all([
      deps.orm
        .select({
          id: orgInvitations.id,
          org_id: orgInvitations.orgId,
          email: orgInvitations.email,
          role: orgInvitations.role,
          status: effectiveStatus,
          delivery_status: sql<string | null>`(
            SELECT CASE
              WHEN j.sent_at IS NOT NULL THEN 'SENT'
              WHEN j.ciphertext IS NOT NULL THEN 'PENDING'
              WHEN "org_invitations"."status" = 'REVOKED' THEN 'CANCELLED'
              ELSE 'FAILED'
            END
            FROM public.console_mail_jobs j
            WHERE j.kind = 'MEMBER_INVITATION' AND j.resource_id = "org_invitations"."id"
            ORDER BY j.created_at DESC LIMIT 1
          )`,
          expires_at: orgInvitations.expiresAt,
          created_at: orgInvitations.createdAt,
        })
        .from(orgInvitations)
        .where(where)
        .orderBy(desc(orgInvitations.createdAt), desc(orgInvitations.id))
        .limit(limit)
        .offset(offset),
      deps.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(orgInvitations)
        .where(where),
    ]);
    return c.json({
      items,
      total: Number(countRows[0]?.total ?? 0),
      ...(hasPaging ? { limit, offset } : {}),
    });
  });

  app.post("/orgs/:orgId/invitations/batch", async (c) => {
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
    const body = await parseJsonBody(
      c,
      z.strictObject({
        items: z.array(inviteMemberSchema).min(1).max(200),
      }),
    );
    const resolvedMail = await deps.settings.resolveRuntimeMail();
    const mail = enterpriseManaged ? requireMail(deps.config, resolvedMail) : undefined;
    const [organization] = await deps.orm
      .select({ name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, orgId));
    const succeeded: Array<Record<string, unknown>> = [];
    const failed: Array<{ email: string; code: string; message: string }> = [];
    const seen = new Set<string>();
    for (const item of body.items) {
      const email = item.email.trim().toLowerCase();
      if (seen.has(email)) {
        failed.push({ email, code: "duplicate_email", message: "Duplicate email in batch" });
        continue;
      }
      seen.add(email);
      if (
        callerRole === "ADMIN" &&
        (item.role === "ADMIN" || (enterpriseManaged && item.role === "FINANCE"))
      ) {
        failed.push({
          email,
          code: "forbidden",
          message: "Only an OWNER can invite members to this role",
        });
        continue;
      }
      const existingMember = await deps.orm
        .select({ userId: orgMembers.userId })
        .from(orgMembers)
        .innerJoin(users, eq(users.id, orgMembers.userId))
        .where(and(eq(orgMembers.orgId, orgId), eq(users.email, email)))
        .limit(1);
      if (existingMember.length > 0) {
        failed.push({
          email,
          code: "already_member",
          message: "User is already a member of this organization",
        });
        continue;
      }
      const rawToken = generateOpaqueToken("stg_inv_");
      const inviteId = crypto.randomUUID();
      try {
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
              role: item.role,
              tokenHash: sha256Hex(rawToken),
              invitedBy: user.id,
              status: "PENDING",
              expiresAt: sql`clock_timestamp() + interval '7 days'`,
            })
            .returning({ expiresAt: orgInvitations.expiresAt });
          const exp = invitation!.expiresAt;
          if (mail) {
            await queueInvitationMail(connection, mail, {
              kind: "MEMBER_INVITATION",
              id: inviteId,
              email,
              expiresAt: exp,
              token: rawToken,
              details: inviteDetails(organization?.name ?? "", item.role),
              enterpriseId: orgId,
            });
          }
          await recordAuditLog(tx, {
            actor: user,
            orgId,
            action: "org.invite",
            targetType: "invitation",
            targetId: inviteId,
            metadata: { email, role: item.role, batch: true },
          });
          return exp;
        });
        succeeded.push({
          id: inviteId,
          org_id: orgId,
          email,
          role: item.role,
          ...(mail
            ? { delivery_status: "PENDING" }
            : { token: rawToken, invitation_token: rawToken }),
          expires_at: expiresAt.toISOString(),
        });
      } catch (err) {
        if (err instanceof GatewayError) {
          failed.push({ email, code: err.code, message: err.message });
        } else {
          failed.push({ email, code: "invite_failed", message: "Invitation could not be created" });
        }
      }
    }
    return c.json({ succeeded, failed }, succeeded.length > 0 ? 201 : 200);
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
    const resolvedMail = await deps.settings.resolveRuntimeMail();
    const mail = enterpriseManaged ? requireMail(deps.config, resolvedMail) : undefined;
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
      const exp = invitation!.expiresAt;
      if (mail) {
        const [organization] = await tx
          .select({ name: organizations.name })
          .from(organizations)
          .where(eq(organizations.id, orgId));
        await queueInvitationMail(connection, mail, {
          kind: "MEMBER_INVITATION",
          id: inviteId,
          email,
          expiresAt: exp,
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
      return exp;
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
    const { role, enterpriseManaged } = await requireOrgMember(deps.orm, user.id, orgId, [
      "OWNER",
      "ADMIN",
    ]);
    await deps.db.begin(async (tx) => {
      const [updated] = await tx`
        UPDATE public.org_invitations SET status = 'REVOKED'
        WHERE id = ${invitationId} AND org_id = ${orgId} AND status = 'PENDING'
          AND (${role} = 'OWNER' OR (role <> 'ADMIN' AND (NOT ${enterpriseManaged} OR role <> 'FINANCE')))
        RETURNING id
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
    const resolvedMail = await deps.settings.resolveRuntimeMail();
    const mail = enterpriseManaged
      ? requireMail(deps.config, resolvedMail)
      : (resolvedMail ?? deps.config.mail);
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
}
