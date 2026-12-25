import {
  acceptOrgInvitationInputSchema,
  batchOrgInvitationsInputSchema,
  createOrgInvitationInputSchema,
  GatewayError,
  type OrgInvitationView,
} from "@gateway/contracts";
import type { OrganizationKind } from "@gateway/db";
import type { SQL } from "bun";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  extractPgCode,
  getClientIp,
  parseJsonBody,
  parseQuery,
  requireUuid,
  writeAuditLog,
} from "../http.ts";
import {
  buildInviteUrl,
  createBatchInvitationsInTx,
  enqueueOrgInviteMailInTx,
  findInvitationPreviewByHash,
  insertOrgInvitationInTx,
  listPendingInvitationsForEmail,
  maskEmailForPreview,
  ORG_INVITATION_COLUMNS,
  readSmtpEnabled,
  supersedePendingOrgInviteMailJobsInTx,
} from "../lib/org-members.ts";
import { createSessionMiddleware, generateOpaqueToken, hashSessionToken } from "../security.ts";
import { requireOrgMember } from "./client-orgs.ts";

export { enqueueOrgInviteMailInTx, maskEmailForPreview, supersedePendingOrgInviteMailJobsInTx };

const INVITE_TTL_MS = 7 * 86_400_000;

const previewInvitationQuerySchema = z.object({ token: z.string().min(16).max(256) }).strict();

async function acceptInvitationInTx(
  tx: SQL,
  inv: (OrgInvitationView & { expired: boolean }) | undefined,
  userId: string,
  userEmail: string,
  ip: string | null,
): Promise<{ readonly organization_id: string; readonly role: OrgInvitationView["role"] }> {
  if (!inv) throw new GatewayError(404, "invitation_not_found", "Invitation not found");
  if (inv.accepted_at) {
    throw new GatewayError(409, "invitation_already_accepted", "Invitation already accepted");
  }
  if (inv.expired) throw new GatewayError(410, "invitation_expired", "Invitation has expired");
  if (inv.email.toLowerCase() !== userEmail.toLowerCase()) {
    throw new GatewayError(403, "forbidden", "Invitation was issued for a different email");
  }
  const [orgRow] = await tx<{ kind: OrganizationKind; disabled: boolean }[]>`
    SELECT kind, disabled FROM public.organizations WHERE id = ${inv.organization_id}::uuid FOR SHARE
  `;
  if (!orgRow) throw new GatewayError(404, "organization_not_found", "Organization not found");
  if (orgRow.disabled) throw new GatewayError(403, "forbidden", "Organization is disabled");
  if (orgRow.kind === "PERSONAL") {
    throw new GatewayError(
      400,
      "personal_org_single_owner",
      "Personal organizations cannot accept additional members",
    );
  }
  const [existingMember] = await tx<{ user_id: string; suspended: boolean }[]>`
    SELECT user_id, suspended
    FROM public.org_members
    WHERE organization_id = ${inv.organization_id}::uuid AND user_id = ${userId}::uuid
    FOR UPDATE
  `;
  if (existingMember) {
    throw new GatewayError(409, "already_member", "User is already a member of this organization");
  }
  try {
    await tx`
      INSERT INTO public.org_members (organization_id, user_id, role, suspended)
      VALUES (${inv.organization_id}::uuid, ${userId}::uuid, ${inv.role}, false)
    `;
  } catch (error) {
    if (extractPgCode(error) === "23505") {
      throw new GatewayError(
        409,
        "already_member",
        "User is already a member of this organization",
      );
    }
    throw error;
  }
  await tx`UPDATE public.org_invitations SET accepted_at = now() WHERE id = ${inv.id}::uuid`;
  await supersedePendingOrgInviteMailJobsInTx(tx, inv.id);
  await writeAuditLog(tx, {
    actorUserId: userId,
    organizationId: inv.organization_id,
    action: "org_invitation.accept",
    targetType: "org_invitation",
    targetId: inv.id,
    payload: { role: inv.role },
    ip,
  });
  return { organization_id: inv.organization_id, role: inv.role };
}

export function registerClientOrgInvitationRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireClient = createSessionMiddleware(deps.db, deps.config, "client");

  app.get("/api/v1/orgs/:orgId/invitations", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const rows = await deps.db.unsafe<OrgInvitationView[]>(
      `SELECT ${ORG_INVITATION_COLUMNS}
       FROM public.org_invitations
       WHERE organization_id = $1::uuid
       ORDER BY created_at DESC`,
      [orgId],
    );
    return c.json({ items: rows });
  });

  app.post("/api/v1/orgs/:orgId/invitations", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const actor = await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const input = await parseJsonBody(c, createOrgInvitationInputSchema);
    if (input.role === "OWNER" && actor.role !== "OWNER") {
      throw new GatewayError(403, "forbidden", "Only owners can invite new owners");
    }

    const token = generateOpaqueToken(32);
    const tokenHash = hashSessionToken(token, deps.config.keyPepper);
    const expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();
    const ip = getClientIp(c);

    const [invitation, smtpEnabled] = await Promise.all([
      deps.db.begin("isolation level read committed", async (tx) => {
        const [orgRow] = await tx<{ kind: OrganizationKind; name: string; disabled: boolean }[]>`
          SELECT kind, name, disabled FROM public.organizations WHERE id = ${orgId}::uuid FOR SHARE
        `;
        if (!orgRow)
          throw new GatewayError(404, "organization_not_found", "Organization not found");
        if (orgRow.disabled) throw new GatewayError(403, "forbidden", "Organization is disabled");
        if (orgRow.kind === "PERSONAL") {
          throw new GatewayError(
            400,
            "personal_org_single_owner",
            "Personal organizations cannot invite additional members",
          );
        }
        const [existingMember] = await tx<{ user_id: string }[]>`
          SELECT m.user_id
          FROM public.org_members m
          JOIN public.users u ON u.id = m.user_id
          WHERE m.organization_id = ${orgId}::uuid AND u.email = ${input.email}
        `;
        if (existingMember) {
          throw new GatewayError(
            409,
            "already_member",
            "User is already a member of this organization",
          );
        }
        const [pendingInvite] = await tx<{ id: string }[]>`
          SELECT id
          FROM public.org_invitations
          WHERE organization_id = ${orgId}::uuid
            AND email = ${input.email}
            AND accepted_at IS NULL
            AND expires_at > now()
          LIMIT 1
        `;
        if (pendingInvite) {
          throw new GatewayError(
            409,
            "invitation_already_pending",
            "An active pending invitation already exists for this email",
          );
        }

        const created = await insertOrgInvitationInTx(tx, {
          organizationId: orgId,
          invitedByUserId: auth.user.id,
          email: input.email,
          role: input.role,
          tokenHash,
          expiresAt,
        });
        await enqueueOrgInviteMailInTx(tx, {
          recipientEmail: input.email,
          organizationId: orgId,
          organizationName: orgRow.name,
          invitationId: created.id,
          role: input.role,
          inviteToken: token,
          expiresAt,
          invitedByUserId: auth.user.id,
        });
        await writeAuditLog(tx, {
          actorUserId: auth.user.id,
          organizationId: orgId,
          action: "org_invitation.create",
          targetType: "org_invitation",
          targetId: created.id,
          payload: { email: input.email, role: input.role },
          ip,
        });
        return created;
      }),
      readSmtpEnabled(deps.db, deps.config.smtpConfiguredFallback),
    ]);
    return c.json(
      {
        invitation,
        token,
        invite_url: buildInviteUrl(deps, token),
        mail_delivery: smtpEnabled ? "queued" : "smtp_not_configured",
        mail_sent: false,
      },
      201,
    );
  });

  app.post("/api/v1/orgs/:orgId/invitations/batch", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const actor = await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const input = await parseJsonBody(c, batchOrgInvitationsInputSchema);
    if (actor.role !== "OWNER" && input.items.some((item) => item.role === "OWNER")) {
      throw new GatewayError(403, "forbidden", "Only owners can invite new owners");
    }

    const expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();
    const ip = getClientIp(c);
    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const [orgRow] = await tx<{ kind: OrganizationKind; name: string; disabled: boolean }[]>`
        SELECT kind, name, disabled FROM public.organizations WHERE id = ${orgId}::uuid FOR SHARE
      `;
      if (!orgRow) throw new GatewayError(404, "organization_not_found", "Organization not found");
      if (orgRow.disabled) throw new GatewayError(403, "forbidden", "Organization is disabled");
      if (orgRow.kind === "PERSONAL") {
        throw new GatewayError(
          400,
          "personal_org_single_owner",
          "Personal organizations cannot invite additional members",
        );
      }
      return createBatchInvitationsInTx(tx, deps, {
        organizationId: orgId,
        organizationName: orgRow.name,
        actorUserId: auth.user.id,
        items: input.items,
        expiresAt,
        ip,
        generateToken: () => generateOpaqueToken(32),
        hashToken: (tok) => hashSessionToken(tok, deps.config.keyPepper),
      });
    });

    const smtpEnabled = await readSmtpEnabled(deps.db, deps.config.smtpConfiguredFallback);
    return c.json(
      { ...outcome, mail_delivery: smtpEnabled ? "queued" : "smtp_not_configured" },
      201,
    );
  });

  app.delete("/api/v1/orgs/:orgId/invitations/:invitationId", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const invitationId = requireUuid(c.req.param("invitationId"), "invitationId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const ip = getClientIp(c);

    await deps.db.begin("isolation level read committed", async (tx) => {
      const [inv] = await tx<{ id: string; email: string; accepted_at: string | null }[]>`
        SELECT id, email, accepted_at::text
        FROM public.org_invitations
        WHERE id = ${invitationId}::uuid AND organization_id = ${orgId}::uuid
        FOR UPDATE
      `;
      if (!inv) throw new GatewayError(404, "invitation_not_found", "Invitation not found");
      if (inv.accepted_at !== null) {
        throw new GatewayError(
          409,
          "invitation_already_accepted",
          "Accepted invitations cannot be revoked",
        );
      }
      await tx`
        DELETE FROM public.org_invitations
        WHERE id = ${invitationId}::uuid AND organization_id = ${orgId}::uuid
      `;
      await supersedePendingOrgInviteMailJobsInTx(tx, invitationId);
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: orgId,
        action: "org_invitation.revoke",
        targetType: "org_invitation",
        targetId: invitationId,
        payload: { email: inv.email },
        ip,
      });
    });
    return c.json({ revoked: true, id: invitationId });
  });

  app.post("/api/v1/orgs/:orgId/invitations/:invitationId/resend", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const invitationId = requireUuid(c.req.param("invitationId"), "invitationId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);

    const token = generateOpaqueToken(32);
    const tokenHash = hashSessionToken(token, deps.config.keyPepper);
    const expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();
    const ip = getClientIp(c);

    const invitation = await deps.db.begin("isolation level read committed", async (tx) => {
      const [orgRow] = await tx<{ name: string; disabled: boolean }[]>`
        SELECT name, disabled FROM public.organizations WHERE id = ${orgId}::uuid FOR SHARE
      `;
      if (!orgRow) throw new GatewayError(404, "organization_not_found", "Organization not found");
      if (orgRow.disabled) throw new GatewayError(403, "forbidden", "Organization is disabled");
      const [inv] = await tx<
        { id: string; email: string; role: string; accepted_at: string | null }[]
      >`
        SELECT id, email, role, accepted_at::text
        FROM public.org_invitations
        WHERE id = ${invitationId}::uuid AND organization_id = ${orgId}::uuid
        FOR UPDATE
      `;
      if (!inv) throw new GatewayError(404, "invitation_not_found", "Invitation not found");
      if (inv.accepted_at !== null) {
        throw new GatewayError(
          409,
          "invitation_already_accepted",
          "Accepted invitations cannot be resent",
        );
      }
      const [updated] = await tx.unsafe<OrgInvitationView[]>(
        `UPDATE public.org_invitations
         SET token_hash = $1, expires_at = $2::timestamptz
         WHERE id = $3::uuid AND organization_id = $4::uuid
         RETURNING ${ORG_INVITATION_COLUMNS}`,
        [tokenHash, expiresAt, invitationId, orgId],
      );
      await supersedePendingOrgInviteMailJobsInTx(tx, inv.id);
      await enqueueOrgInviteMailInTx(tx, {
        recipientEmail: inv.email,
        organizationId: orgId,
        organizationName: orgRow.name,
        invitationId: inv.id,
        role: inv.role,
        inviteToken: token,
        expiresAt,
        invitedByUserId: auth.user.id,
      });
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: orgId,
        action: "org_invitation.resend",
        targetType: "org_invitation",
        targetId: invitationId,
        payload: { email: inv.email, expires_at: expiresAt },
        ip,
      });
      return updated!;
    });

    const smtpEnabled = await readSmtpEnabled(deps.db, deps.config.smtpConfiguredFallback);
    return c.json({
      invitation,
      token,
      invite_url: buildInviteUrl(deps, token),
      mail_delivery: smtpEnabled ? "queued" : "smtp_not_configured",
      mail_sent: false,
    });
  });

  app.get("/api/v1/invitations/pending", requireClient, async (c) => {
    const auth = c.get("auth")!;
    if (!auth.user.email_verified) {
      return c.json({ items: [], email_verification_required: true });
    }
    return c.json({ items: await listPendingInvitationsForEmail(deps.db, auth.user.email) });
  });

  app.get("/api/v1/invitations/preview", async (c) => {
    const query = parseQuery(c, previewInvitationQuerySchema);
    const tokenHash = hashSessionToken(query.token, deps.config.keyPepper);
    const row = await findInvitationPreviewByHash(deps.db, tokenHash);
    if (!row) throw new GatewayError(404, "invitation_not_found", "Invitation not found");
    if (row.organization_disabled) {
      throw new GatewayError(403, "forbidden", "Organization is disabled");
    }
    return c.json({
      organization_name: row.organization_name,
      organization_slug: row.organization_slug,
      role: row.role,
      email_masked: maskEmailForPreview(row.email),
      expires_at: row.expires_at,
      status: row.accepted_at ? "accepted" : row.expired ? "expired" : "pending",
    });
  });

  app.post("/api/v1/invitations/accept", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, acceptOrgInvitationInputSchema);
    const tokenHash = hashSessionToken(input.token, deps.config.keyPepper);
    const ip = getClientIp(c);
    const accepted = await deps.db.begin("isolation level read committed", async (tx) => {
      const [inv] = await tx.unsafe<(OrgInvitationView & { expired: boolean })[]>(
        `SELECT ${ORG_INVITATION_COLUMNS}, (expires_at <= now()) AS expired
         FROM public.org_invitations WHERE token_hash = $1 FOR UPDATE`,
        [tokenHash],
      );
      return acceptInvitationInTx(tx, inv, auth.user.id, auth.user.email, ip);
    });
    return c.json({ accepted: true, ...accepted });
  });

  app.post("/api/v1/invitations/:invitationId/accept", requireClient, async (c) => {
    const auth = c.get("auth")!;
    if (!auth.user.email_verified) {
      throw new GatewayError(
        403,
        "email_verification_required",
        "Verify your email address before accepting invitations by ID",
      );
    }
    const invitationId = requireUuid(c.req.param("invitationId"), "invitationId");
    const ip = getClientIp(c);
    const accepted = await deps.db.begin("isolation level read committed", async (tx) => {
      const [inv] = await tx.unsafe<(OrgInvitationView & { expired: boolean })[]>(
        `SELECT ${ORG_INVITATION_COLUMNS}, (expires_at <= now()) AS expired
         FROM public.org_invitations WHERE id = $1::uuid FOR UPDATE`,
        [invitationId],
      );
      return acceptInvitationInTx(tx, inv, auth.user.id, auth.user.email, ip);
    });
    return c.json({ accepted: true, ...accepted });
  });
}
