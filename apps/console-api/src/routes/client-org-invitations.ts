import {
  acceptOrgInvitationInputSchema,
  batchOrgInvitationsInputSchema,
  createOrgInvitationInputSchema,
  GatewayError,
  type OrgInvitationView,
} from "@gateway/contracts";
import { fastUuidV7, type OrganizationKind } from "@gateway/db";
import type { SQL } from "bun";
import type { Hono } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import { getClientIp, parseJsonBody, requireUuid, TS_ISO_FMT, writeAuditLog } from "../http.ts";
import { createSessionMiddleware, generateOpaqueToken, hashSessionToken } from "../security.ts";
import { requireOrgMember } from "./client-orgs.ts";

const INVITE_TTL_MS = 7 * 86_400_000;

export async function enqueueOrgInviteMailInTx(
  tx: SQL,
  input: {
    readonly recipientEmail: string;
    readonly organizationId: string;
    readonly organizationName: string;
    readonly invitationId: string;
    readonly role: string;
    readonly inviteToken: string;
    readonly expiresAt: string;
    readonly invitedByUserId: string;
  },
): Promise<void> {
  const mailId = fastUuidV7();
  await tx`
    INSERT INTO public.mail_jobs (
      id, recipient_email, template, subject, payload, status, attempts, next_attempt_at
    )
    VALUES (
      ${mailId}::uuid,
      ${input.recipientEmail.toLowerCase()},
      'ORG_INVITE',
      ${`Invitation to join ${input.organizationName} on Super Token Gateway`},
      ${tx.json({
        organization_id: input.organizationId,
        organization_name: input.organizationName,
        invitation_id: input.invitationId,
        role: input.role,
        invite_token: input.inviteToken,
        expires_at: input.expiresAt,
        invited_by_user_id: input.invitedByUserId,
      })},
      'PENDING',
      0,
      now()
    )
  `;
}

export function registerClientOrgInvitationRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireClient = createSessionMiddleware(deps.db, deps.config, "client");

  app.get("/api/v1/orgs/:orgId/invitations", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const rows = await deps.db<OrgInvitationView[]>`
      SELECT
        id,
        organization_id,
        invited_by_user_id,
        email,
        role,
        to_char(expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
        to_char(accepted_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS accepted_at,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      FROM public.org_invitations
      WHERE organization_id = ${orgId}::uuid
      ORDER BY created_at DESC
    `;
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

    const invitation = await deps.db.begin("isolation level read committed", async (tx) => {
      const [orgRow] = await tx<{ kind: OrganizationKind; name: string }[]>`
        SELECT kind, name FROM public.organizations WHERE id = ${orgId}::uuid FOR SHARE
      `;
      if (!orgRow) throw new GatewayError(404, "organization_not_found", "Organization not found");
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

      const [created] = await tx<OrgInvitationView[]>`
        INSERT INTO public.org_invitations (
          organization_id, invited_by_user_id, email, role, token_hash, expires_at
        )
        VALUES (
          ${orgId}::uuid,
          ${auth.user.id}::uuid,
          ${input.email},
          ${input.role},
          ${tokenHash},
          ${expiresAt}::timestamptz
        )
        RETURNING
          id,
          organization_id,
          invited_by_user_id,
          email,
          role,
          to_char(expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
          to_char(accepted_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS accepted_at,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      `;
      await enqueueOrgInviteMailInTx(tx, {
        recipientEmail: input.email,
        organizationId: orgId,
        organizationName: orgRow.name,
        invitationId: created!.id,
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
        targetId: created!.id,
        payload: { email: input.email, role: input.role },
        ip,
      });
      return created!;
    });
    return c.json({ invitation, token }, 201);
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
      const [orgRow] = await tx<{ kind: OrganizationKind; name: string }[]>`
        SELECT kind, name FROM public.organizations WHERE id = ${orgId}::uuid FOR SHARE
      `;
      if (!orgRow) throw new GatewayError(404, "organization_not_found", "Organization not found");
      if (orgRow.kind === "PERSONAL") {
        throw new GatewayError(
          400,
          "personal_org_single_owner",
          "Personal organizations cannot invite additional members",
        );
      }

      const memberEmails = new Set(
        (
          await tx<{ email: string }[]>`
            SELECT u.email
            FROM public.org_members m
            JOIN public.users u ON u.id = m.user_id
            WHERE m.organization_id = ${orgId}::uuid
          `
        ).map((row) => row.email.toLowerCase()),
      );
      const pendingEmails = new Set(
        (
          await tx<{ email: string }[]>`
            SELECT email
            FROM public.org_invitations
            WHERE organization_id = ${orgId}::uuid
              AND accepted_at IS NULL
              AND expires_at > now()
          `
        ).map((row) => row.email.toLowerCase()),
      );

      const seenInBatch = new Set<string>();
      const created: { invitation: OrgInvitationView; token: string }[] = [];
      const skipped: { email: string; reason: string }[] = [];

      for (const item of input.items) {
        const email = item.email.toLowerCase();
        if (seenInBatch.has(email)) {
          skipped.push({ email, reason: "duplicate_in_batch" });
          continue;
        }
        seenInBatch.add(email);
        if (memberEmails.has(email)) {
          skipped.push({ email, reason: "already_member" });
          continue;
        }
        if (pendingEmails.has(email)) {
          skipped.push({ email, reason: "invitation_already_pending" });
          continue;
        }
        const token = generateOpaqueToken(32);
        const tokenHash = hashSessionToken(token, deps.config.keyPepper);
        const [inv] = await tx<OrgInvitationView[]>`
          INSERT INTO public.org_invitations (
            organization_id, invited_by_user_id, email, role, token_hash, expires_at
          )
          VALUES (
            ${orgId}::uuid,
            ${auth.user.id}::uuid,
            ${email},
            ${item.role},
            ${tokenHash},
            ${expiresAt}::timestamptz
          )
          RETURNING
            id,
            organization_id,
            invited_by_user_id,
            email,
            role,
            to_char(expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
            to_char(accepted_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS accepted_at,
            to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
        `;
        await enqueueOrgInviteMailInTx(tx, {
          recipientEmail: email,
          organizationId: orgId,
          organizationName: orgRow.name,
          invitationId: inv!.id,
          role: item.role,
          inviteToken: token,
          expiresAt,
          invitedByUserId: auth.user.id,
        });
        pendingEmails.add(email);
        created.push({ invitation: inv!, token });
      }

      if (created.length > 0) {
        await writeAuditLog(tx, {
          actorUserId: auth.user.id,
          organizationId: orgId,
          action: "org_invitation.batch_create",
          targetType: "organization",
          targetId: orgId,
          payload: {
            created_count: created.length,
            skipped_count: skipped.length,
            emails: created.map((entry) => entry.invitation.email),
          },
          ip,
        });
      }
      return { created, skipped };
    });

    return c.json(outcome, 201);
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
      const [orgRow] = await tx<{ name: string }[]>`
        SELECT name FROM public.organizations WHERE id = ${orgId}::uuid FOR SHARE
      `;
      if (!orgRow) throw new GatewayError(404, "organization_not_found", "Organization not found");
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
      const [updated] = await tx<OrgInvitationView[]>`
        UPDATE public.org_invitations
        SET token_hash = ${tokenHash}, expires_at = ${expiresAt}::timestamptz
        WHERE id = ${invitationId}::uuid AND organization_id = ${orgId}::uuid
        RETURNING
          id,
          organization_id,
          invited_by_user_id,
          email,
          role,
          to_char(expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
          to_char(accepted_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS accepted_at,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      `;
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

    return c.json({ invitation, token });
  });

  app.post("/api/v1/invitations/accept", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, acceptOrgInvitationInputSchema);
    const tokenHash = hashSessionToken(input.token, deps.config.keyPepper);
    const ip = getClientIp(c);
    const accepted = await deps.db.begin("isolation level read committed", async (tx) => {
      const [inv] = await tx<(OrgInvitationView & { expired: boolean })[]>`
        SELECT
          id,
          organization_id,
          invited_by_user_id,
          email,
          role,
          to_char(expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
          to_char(accepted_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS accepted_at,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
          (expires_at <= now()) AS expired
        FROM public.org_invitations
        WHERE token_hash = ${tokenHash}
        FOR UPDATE
      `;
      if (!inv) throw new GatewayError(404, "invitation_not_found", "Invitation not found");
      if (inv.accepted_at) {
        throw new GatewayError(409, "invitation_already_accepted", "Invitation already accepted");
      }
      if (inv.expired) {
        throw new GatewayError(410, "invitation_expired", "Invitation has expired");
      }
      if (inv.email !== auth.user.email) {
        throw new GatewayError(403, "forbidden", "Invitation was issued for a different email");
      }
      const [orgRow] = await tx<{ kind: OrganizationKind }[]>`
        SELECT kind FROM public.organizations WHERE id = ${inv.organization_id}::uuid FOR SHARE
      `;
      if (!orgRow) throw new GatewayError(404, "organization_not_found", "Organization not found");
      if (orgRow.kind === "PERSONAL") {
        throw new GatewayError(
          400,
          "personal_org_single_owner",
          "Personal organizations cannot accept additional members",
        );
      }
      await tx`
        UPDATE public.org_invitations
        SET accepted_at = now()
        WHERE id = ${inv.id}::uuid
      `;
      await tx`
        INSERT INTO public.org_members (organization_id, user_id, role, suspended)
        VALUES (${inv.organization_id}::uuid, ${auth.user.id}::uuid, ${inv.role}, false)
        ON CONFLICT (organization_id, user_id) DO NOTHING
      `;
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: inv.organization_id,
        action: "org_invitation.accept",
        targetType: "org_invitation",
        targetId: inv.id,
        payload: { role: inv.role },
        ip,
      });
      return { organization_id: inv.organization_id, role: inv.role };
    });
    return c.json({ accepted: true, ...accepted });
  });
}
