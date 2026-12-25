import { revokeActiveMemberAllocationInTx, type HydratedMemberAllocation } from "@gateway/billing";
import type { OrgInvitationView, OrgMemberView } from "@gateway/contracts";
import { fastUuidV7, type OrganizationKind, type OrgMemberRole } from "@gateway/db";
import type { SQL } from "bun";
import type { ConsoleDeps } from "../deps.ts";
import { parsePlatformSettingValue, TS_ISO_FMT, writeAuditLog } from "../http.ts";

export type OrgMemberLockRow = {
  readonly user_id: string;
  readonly role: OrgMemberRole;
  readonly suspended: boolean;
};

export const ORG_INVITATION_COLUMNS = `
  id,
  organization_id,
  invited_by_user_id,
  email,
  role,
  to_char(expires_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS expires_at,
  to_char(accepted_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS accepted_at,
  to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at
`;

export async function readSmtpEnabled(sql: SQL, smtpConfiguredFallback: boolean): Promise<boolean> {
  const [row] = await sql<{ value: unknown }[]>`
    SELECT value FROM public.platform_settings WHERE key = 'smtp_enabled'
  `;
  const parsed = parsePlatformSettingValue(row?.value);
  if (typeof parsed === "boolean") return parsed;
  if (typeof parsed === "string") return parsed.trim().toLowerCase() === "true";
  return smtpConfiguredFallback;
}

export function buildInviteUrl(deps: ConsoleDeps, token: string): string {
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

export async function supersedePendingOrgInviteMailJobsInTx(
  tx: SQL,
  invitationId: string,
): Promise<void> {
  await tx`
    UPDATE public.mail_jobs
    SET
      status = 'FAILED',
      last_error = 'superseded',
      payload = (payload - 'invite_token' - 'invite_url') || ${tx.json({ superseded: true })}
    WHERE template = 'ORG_INVITE'
      AND status = 'PENDING'
      AND payload->>'invitation_id' = ${invitationId}
  `;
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

export async function insertOrgInvitationInTx(
  tx: SQL,
  params: {
    readonly organizationId: string;
    readonly invitedByUserId: string;
    readonly email: string;
    readonly role: OrgMemberRole;
    readonly tokenHash: string;
    readonly expiresAt: string;
  },
): Promise<OrgInvitationView> {
  const [created] = await tx.unsafe<OrgInvitationView[]>(
    `INSERT INTO public.org_invitations (
       organization_id, invited_by_user_id, email, role, token_hash, expires_at
     )
     VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::timestamptz)
     RETURNING ${ORG_INVITATION_COLUMNS}`,
    [
      params.organizationId,
      params.invitedByUserId,
      params.email,
      params.role,
      params.tokenHash,
      params.expiresAt,
    ],
  );
  return created!;
}

export type PendingOrgInvitationRow = OrgInvitationView & {
  organization_name: string;
  organization_slug: string;
  invited_by_email: string | null;
  invited_by_name: string | null;
};

export async function listPendingInvitationsForEmail(
  db: SQL,
  email: string,
): Promise<PendingOrgInvitationRow[]> {
  return db<PendingOrgInvitationRow[]>`
    SELECT
      i.id, i.organization_id,
      o.name AS organization_name, o.slug AS organization_slug,
      i.invited_by_user_id, inviter.email AS invited_by_email, inviter.name AS invited_by_name,
      i.email, i.role,
      to_char(i.expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
      to_char(i.accepted_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS accepted_at,
      to_char(i.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
    FROM public.org_invitations i
    JOIN public.organizations o ON o.id = i.organization_id
    LEFT JOIN public.users inviter ON inviter.id = i.invited_by_user_id
    WHERE lower(i.email) = lower(${email})
      AND i.accepted_at IS NULL
      AND i.expires_at > now()
      AND o.disabled = false
    ORDER BY i.created_at DESC, i.id DESC
  `;
}

export async function findInvitationPreviewByHash(db: SQL, tokenHash: string) {
  const [row] = await db<
    {
      organization_name: string;
      organization_slug: string;
      organization_disabled: boolean;
      role: OrgInvitationView["role"];
      email: string;
      expires_at: string;
      accepted_at: string | null;
      expired: boolean;
    }[]
  >`
    SELECT
      o.name AS organization_name, o.slug AS organization_slug,
      o.disabled AS organization_disabled,
      i.role, i.email,
      to_char(i.expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
      to_char(i.accepted_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS accepted_at,
      (i.expires_at <= now()) AS expired
    FROM public.org_invitations i
    JOIN public.organizations o ON o.id = i.organization_id
    WHERE i.token_hash = ${tokenHash}
  `;
  return row ?? null;
}

export async function createBatchInvitationsInTx(
  tx: SQL,
  deps: ConsoleDeps,
  params: {
    readonly organizationId: string;
    readonly organizationName: string;
    readonly actorUserId: string;
    readonly items: readonly { readonly email: string; readonly role: OrgMemberRole }[];
    readonly expiresAt: string;
    readonly ip: string | null;
    readonly generateToken: () => string;
    readonly hashToken: (token: string) => string;
  },
): Promise<{
  readonly created: { invitation: OrgInvitationView; token: string; invite_url: string }[];
  readonly skipped: { email: string; reason: string }[];
}> {
  const [memberRows, pendingRows] = await Promise.all([
    tx<{ email: string }[]>`
      SELECT u.email
      FROM public.org_members m
      JOIN public.users u ON u.id = m.user_id
      WHERE m.organization_id = ${params.organizationId}::uuid
    `,
    tx<{ email: string }[]>`
      SELECT email
      FROM public.org_invitations
      WHERE organization_id = ${params.organizationId}::uuid
        AND accepted_at IS NULL
        AND expires_at > now()
    `,
  ]);
  const memberEmails = new Set(memberRows.map((row) => row.email.toLowerCase()));
  const pendingEmails = new Set(pendingRows.map((row) => row.email.toLowerCase()));
  const seenInBatch = new Set<string>();
  const created: { invitation: OrgInvitationView; token: string; invite_url: string }[] = [];
  const skipped: { email: string; reason: string }[] = [];

  for (const item of params.items) {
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
    const token = params.generateToken();
    const inv = await insertOrgInvitationInTx(tx, {
      organizationId: params.organizationId,
      invitedByUserId: params.actorUserId,
      email,
      role: item.role,
      tokenHash: params.hashToken(token),
      expiresAt: params.expiresAt,
    });
    await enqueueOrgInviteMailInTx(tx, {
      recipientEmail: email,
      organizationId: params.organizationId,
      organizationName: params.organizationName,
      invitationId: inv.id,
      role: item.role,
      inviteToken: token,
      expiresAt: params.expiresAt,
      invitedByUserId: params.actorUserId,
    });
    pendingEmails.add(email);
    created.push({ invitation: inv, token, invite_url: buildInviteUrl(deps, token) });
  }

  if (created.length > 0) {
    await writeAuditLog(tx, {
      actorUserId: params.actorUserId,
      organizationId: params.organizationId,
      action: "org_invitation.batch_create",
      targetType: "organization",
      targetId: params.organizationId,
      payload: {
        created_count: created.length,
        skipped_count: skipped.length,
        emails: created.map((entry) => entry.invitation.email),
      },
      ip: params.ip,
    });
  }
  return { created, skipped };
}

export async function lockOrgKindAndMembersInTx(
  tx: SQL,
  orgId: string,
): Promise<{ readonly kind: OrganizationKind; readonly members: OrgMemberLockRow[] } | null> {
  const [orgRow] = await tx<{ kind: OrganizationKind }[]>`
    SELECT kind FROM public.organizations WHERE id = ${orgId}::uuid FOR SHARE
  `;
  if (!orgRow) return null;
  const members = await tx<OrgMemberLockRow[]>`
    SELECT user_id, role, suspended
    FROM public.org_members
    WHERE organization_id = ${orgId}::uuid
    FOR UPDATE
  `;
  return { kind: orgRow.kind, members };
}

export function countOtherActiveOwners(
  members: readonly OrgMemberLockRow[],
  excludeUserId: string,
): number {
  return members.filter(
    (member) => member.role === "OWNER" && !member.suspended && member.user_id !== excludeUserId,
  ).length;
}

export async function persistOrgMemberUpdateInTx(
  tx: SQL,
  params: {
    readonly organizationId: string;
    readonly targetUserId: string;
    readonly actorUserId: string;
    readonly nextRole: OrgMemberRole;
    readonly nextSuspended: boolean;
    readonly action: string;
    readonly ip: string | null;
  },
): Promise<OrgMemberView> {
  const [updated] = await tx<OrgMemberView[]>`
    UPDATE public.org_members
    SET role = ${params.nextRole}, suspended = ${params.nextSuspended}
    WHERE organization_id = ${params.organizationId}::uuid
      AND user_id = ${params.targetUserId}::uuid
    RETURNING
      organization_id,
      user_id,
      role,
      suspended,
      to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
  `;
  await writeAuditLog(tx, {
    actorUserId: params.actorUserId,
    organizationId: params.organizationId,
    action: params.action,
    targetType: "org_member",
    targetId: params.targetUserId,
    payload: {
      role: params.nextRole,
      suspended: params.nextSuspended,
    },
    ip: params.ip,
  });
  return updated!;
}

export async function executeOrgMemberRemovalInTx(
  tx: SQL,
  params: {
    readonly organizationId: string;
    readonly targetUserId: string;
    readonly actorUserId: string;
    readonly allocationRevokeReason: string;
    readonly auditAction: string;
    readonly ip: string | null;
  },
): Promise<{
  readonly revokedHashes: string[];
  readonly allocationSnapshot: HydratedMemberAllocation | null;
}> {
  const memberKeys = await tx<{ key_hash: string }[]>`
    UPDATE public.api_keys
    SET enabled = false, revoked_at = COALESCE(revoked_at, now())
    WHERE organization_id = ${params.organizationId}::uuid
      AND member_user_id = ${params.targetUserId}::uuid
    RETURNING key_hash
  `;
  const revokedAlloc = await revokeActiveMemberAllocationInTx(tx, {
    organizationId: params.organizationId,
    userId: params.targetUserId,
    actorUserId: params.actorUserId,
    reason: params.allocationRevokeReason,
  });
  await tx`
    DELETE FROM public.org_members
    WHERE organization_id = ${params.organizationId}::uuid
      AND user_id = ${params.targetUserId}::uuid
  `;
  await writeAuditLog(tx, {
    actorUserId: params.actorUserId,
    organizationId: params.organizationId,
    action: params.auditAction,
    targetType: "org_member",
    targetId: params.targetUserId,
    payload: {
      removed_user_id: params.targetUserId,
      allocation_revoked: revokedAlloc.revoked,
      revoked_keys_count: memberKeys.length,
    },
    ip: params.ip,
  });
  return {
    revokedHashes: memberKeys.map((row) => row.key_hash),
    allocationSnapshot: revokedAlloc.snapshot,
  };
}
