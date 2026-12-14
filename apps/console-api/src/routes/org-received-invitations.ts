import { Hono } from "hono";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { GatewayError } from "@gateway/contracts";
import { recordAuditLog, sha256Hex } from "../auth.ts";
import { organizations, orgInvitations, orgMembers } from "../db/schema.ts";
import { syncEnterpriseMember } from "../enterprise-members.ts";
import {
  parseJsonBody,
  parseUuid,
  requireClientAuth,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

const previewSchema = z.strictObject({
  invitation_token: z.string().min(16).max(256),
});

export function createReceivedInvitationRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  const auth = requireClientAuth(deps);

  app.post("/invitations/preview", async (c) => {
    const body = await parseJsonBody(c, previewSchema);
    const hash = sha256Hex(body.invitation_token);
    const [row] = await deps.db<
      Array<{
        id: string;
        org_id: string;
        org_name: string;
        email: string;
        role: string;
        status: string;
        expires_at: Date;
      }>
    >`
      SELECT i.id, i.org_id, o.name AS org_name, i.email, i.role,
             CASE WHEN i.status = 'PENDING' AND i.expires_at <= clock_timestamp()
               THEN 'EXPIRED' ELSE i.status END AS status,
             i.expires_at
      FROM public.org_invitations i
      JOIN public.organizations o ON o.id = i.org_id
      WHERE i.token_hash = ${hash}
      LIMIT 1
    `;
    if (!row || row.status !== "PENDING") {
      throw new GatewayError(404, "not_found", "Invitation is unavailable or expired");
    }
    return c.json(row);
  });

  app.get("/invitations/received", auth, async (c) => {
    const user = c.get("user");
    const items = await deps.db<
      Array<{
        id: string;
        org_id: string;
        org_name: string;
        org_slug: string;
        email: string;
        role: string;
        status: string;
        expires_at: Date;
        created_at: Date;
      }>
    >`
      SELECT i.id, i.org_id, o.name AS org_name, o.slug AS org_slug, i.email, i.role,
             CASE WHEN i.status = 'PENDING' AND i.expires_at <= clock_timestamp()
               THEN 'EXPIRED' ELSE i.status END AS status,
             i.expires_at, i.created_at
      FROM public.org_invitations i
      JOIN public.organizations o ON o.id = i.org_id
      WHERE lower(i.email) = lower(${user.email})
      ORDER BY i.created_at DESC, i.id DESC
      LIMIT 100
    `;
    return c.json({ items });
  });

  app.post("/invitations/by-id/:invitationId/accept", auth, async (c) => {
    const user = c.get("user");
    const invitationId = parseUuid(c.req.param("invitationId"), "invitationId");
    const outcome = await deps.orm.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(88421001)`);
      const [inv] = await tx
        .select()
        .from(orgInvitations)
        .where(eq(orgInvitations.id, invitationId))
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
        .values({ orgId: inv.orgId, userId: user.id, role: inv.role })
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
        metadata: { role: outcome.role, invitation_id: invitationId },
      });
    }
    let status: string | undefined;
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

  app.post("/invitations/by-id/:invitationId/decline", auth, async (c) => {
    const user = c.get("user");
    const invitationId = parseUuid(c.req.param("invitationId"), "invitationId");
    const [updated] = await deps.db<Array<{ id: string; org_id: string }>>`
      UPDATE public.org_invitations
      SET status = 'REVOKED'
      WHERE id = ${invitationId}
        AND lower(email) = lower(${user.email})
        AND status = 'PENDING'
      RETURNING id, org_id
    `;
    if (!updated) throw new GatewayError(404, "not_found", "Pending invitation not found");
    await recordAuditLog(deps.orm, {
      actor: user,
      orgId: updated.org_id,
      action: "org.invitation_decline",
      targetType: "invitation",
      targetId: invitationId,
    });
    return c.json({ ok: true, id: invitationId });
  });

  return app;
}
