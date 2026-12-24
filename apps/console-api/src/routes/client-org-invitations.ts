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
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  getClientIp,
  parseJsonBody,
  parsePlatformSettingValue,
  parseQuery,
  requireUuid,
  TS_ISO_FMT,
  writeAuditLog,
} from "../http.ts";
import { createSessionMiddleware, generateOpaqueToken, hashSessionToken } from "../security.ts";
import { requireOrgMember } from "./client-orgs.ts";

const INVITE_TTL_MS = 7 * 86_400_000;

const previewInvitationQuerySchema = z
  .object({
    token: z.string().min(16).max(256),
  })
  .strict();

async function readSmtpEnabled(sql: SQL): Promise<boolean> {
  const [row] = await sql<{ value: unknown }[]>`
    SELECT value FROM public.platform_settings WHERE key = 'smtp_enabled'
  `;
  const parsed = parsePlatformSettingValue(row?.value);
  if (typeof parsed === "boolean") return parsed;
  if (typeof parsed === "string") return parsed.trim().toLowerCase() === "true";
  return Boolean(process.env.SMTP_HOST?.trim());
}

function buildInviteUrl(deps: ConsoleDeps, token: string): string {
  const origin = (deps.config.clientOrigins[0] ?? "").replace(/\/+$/, "");
  return `${origin}/join?token=${encodeURIComponent(token)}`;
}

export function maskEmailForPreview(email: string): string {
  const trimmed = email.trim().toLowerCase();
  const atIdx = trimmed.indexOf("@");
  if (atIdx <= 0 || atIdx === trimmed.length - 1) return "***";
  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1);
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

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
  if (inv.expired) {
    throw new GatewayError(410, "invitation_expired", "Invitation has expired");
  }
  if (inv.email.toLowerCase() !== userEmail.toLowerCase()) {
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
    VALUES (${inv.organization_id}::uuid, ${userId}::uuid, ${inv.role}, false)
    ON CONFLICT (organization_id, user_id) DO NOTHING
  `;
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

    const [invitation, smtpEnabled] = await Promise.all([
      deps.db.begin("isolation level read committed", async (tx) => {
        const [orgRow] = await tx<{ kind: OrganizationKind; name: string }[]>`
          SELECT kind, name FROM public.organizations WHERE id = ${orgId}::uuid FOR SHARE
        `;
        if (!orgRow)
          throw new GatewayError(404, "organization_not_found", "Organization not found");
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
      }),
      readSmtpEnabled(deps.db),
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
      const created: { invitation: OrgInvitationView; token: string; invite_url: string }[] = [];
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
        created.push({ invitation: inv!, token, invite_url: buildInviteUrl(deps, token) });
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

    const smtpEnabled = await readSmtpEnabled(deps.db);
    return c.json(
      {
        ...outcome,
        mail_delivery: smtpEnabled ? "queued" : "smtp_not_configured",
      },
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

    const smtpEnabled = await readSmtpEnabled(deps.db);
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
    const rows = await deps.db<
      (OrgInvitationView & {
        organization_name: string;
        organization_slug: string;
        invited_by_email: string | null;
        invited_by_name: string | null;
      })[]
    >`
      SELECT
        i.id,
        i.organization_id,
        o.name AS organization_name,
        o.slug AS organization_slug,
        i.invited_by_user_id,
        inviter.email AS invited_by_email,
        inviter.name AS invited_by_name,
        i.email,
        i.role,
        to_char(i.expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
        to_char(i.accepted_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS accepted_at,
        to_char(i.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      FROM public.org_invitations i
      JOIN public.organizations o ON o.id = i.organization_id
      LEFT JOIN public.users inviter ON inviter.id = i.invited_by_user_id
      WHERE lower(i.email) = lower(${auth.user.email})
        AND i.accepted_at IS NULL
        AND i.expires_at > now()
        AND o.disabled = false
      ORDER BY i.created_at DESC, i.id DESC
    `;
    return c.json({ items: rows });
  });

  app.get("/api/v1/invitations/preview", async (c) => {
    const query = parseQuery(c, previewInvitationQuerySchema);
    const tokenHash = hashSessionToken(query.token, deps.config.keyPepper);
    const [row] = await deps.db<
      {
        organization_name: string;
        organization_slug: string;
        role: OrgInvitationView["role"];
        email: string;
        expires_at: string;
        accepted_at: string | null;
        expired: boolean;
      }[]
    >`
      SELECT
        o.name AS organization_name,
        o.slug AS organization_slug,
        i.role,
        i.email,
        to_char(i.expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
        to_char(i.accepted_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS accepted_at,
        (i.expires_at <= now()) AS expired
      FROM public.org_invitations i
      JOIN public.organizations o ON o.id = i.organization_id
      WHERE i.token_hash = ${tokenHash}
    `;
    if (!row) {
      throw new GatewayError(404, "invitation_not_found", "Invitation not found");
    }
    const status: "pending" | "accepted" | "expired" = row.accepted_at
      ? "accepted"
      : row.expired
        ? "expired"
        : "pending";
    return c.json({
      organization_name: row.organization_name,
      organization_slug: row.organization_slug,
      role: row.role,
      email_masked: maskEmailForPreview(row.email),
      expires_at: row.expires_at,
      status,
    });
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
        WHERE id = ${invitationId}::uuid
        FOR UPDATE
      `;
      return acceptInvitationInTx(tx, inv, auth.user.id, auth.user.email, ip);
    });
    return c.json({ accepted: true, ...accepted });
  });
}
