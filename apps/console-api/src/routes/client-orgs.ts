import { switchOrganizationCurrency } from "@gateway/billing";
import {
  acceptOrgInvitationInputSchema,
  createOrganizationInputSchema,
  createOrgInvitationInputSchema,
  GatewayError,
  settlementCurrencySchema,
  updateOrgMemberRoleInputSchema,
  type OrganizationView,
  type OrgInvitationView,
  type OrgMemberView,
} from "@gateway/contracts";
import type { OrganizationKind, OrgMemberRole } from "@gateway/db";
import type { SQL } from "bun";
import type { Hono } from "hono";
import { z } from "zod";
import { createOrgWithWalletInTx, type ConsoleDeps, type ConsoleEnv } from "../deps.ts";
import { getClientIp, parseJsonBody, requireUuid, TS_ISO_FMT, writeAuditLog } from "../http.ts";
import { createSessionMiddleware, generateOpaqueToken, hashSessionToken } from "../security.ts";
import { registerClientOrgApiKeyRoutes } from "./client-org-api-keys.ts";

export type OrgMembership = {
  readonly organizationId: string;
  readonly role: OrgMemberRole;
};

export async function requireOrgMember(
  db: SQL,
  organizationId: string,
  userId: string,
  allowedRoles?: readonly OrgMemberRole[],
): Promise<OrgMembership> {
  const [row] = await db<{ role: OrgMemberRole }[]>`
    SELECT role
    FROM public.org_members
    WHERE organization_id = ${organizationId}::uuid AND user_id = ${userId}::uuid
  `;
  if (!row) {
    throw new GatewayError(403, "forbidden", "You do not have access to this organization");
  }
  if (allowedRoles && !allowedRoles.includes(row.role)) {
    throw new GatewayError(403, "forbidden", "Insufficient organization permissions");
  }
  return { organizationId, role: row.role };
}

const clientUpdateOrgSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    settlement_currency: settlementCurrencySchema.optional(),
  })
  .strict()
  .refine((v) => v.name !== undefined || v.settlement_currency !== undefined, {
    message: "At least one field must be provided",
  });

type OrgListRow = OrganizationView & {
  member_role: OrgMemberRole;
};

const ORG_COLUMNS = `
  o.id,
  o.name,
  o.slug,
  o.kind,
  o.settlement_currency,
  o.referral_code,
  o.referred_by_org_id,
  o.min_balance_atoms::text,
  o.max_concurrency,
  o.disabled,
  to_char(o.created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at
`;

export function registerClientOrgRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireClient = createSessionMiddleware(deps.db, deps.config, "client");

  app.get("/api/v1/orgs", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const rows = await deps.db.unsafe<OrgListRow[]>(
      `SELECT ${ORG_COLUMNS}, m.role AS member_role
       FROM public.organizations o
       JOIN public.org_members m ON m.organization_id = o.id
       WHERE m.user_id = $1::uuid
       ORDER BY o.created_at ASC`,
      [auth.user.id],
    );
    return c.json({ items: rows });
  });

  app.post("/api/v1/orgs", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, createOrganizationInputSchema);
    const org = await deps.db.begin("isolation level read committed", async (tx) => {
      let referredByOrgId: string | null = null;
      if (input.referral_code) {
        const trimmedCode = input.referral_code.trim();
        const [refOrg] = await tx<{ id: string; disabled: boolean }[]>`
          SELECT id, disabled
          FROM public.organizations
          WHERE referral_code = ${trimmedCode}
        `;
        if (!refOrg) {
          throw new GatewayError(400, "invalid_referral_code", "Referral code is invalid");
        }
        if (refOrg.disabled) {
          throw new GatewayError(
            400,
            "self_referral_forbidden",
            "Referrer organization is disabled",
          );
        }
        const [selfMember] = await tx<{ role: OrgMemberRole }[]>`
          SELECT role
          FROM public.org_members
          WHERE organization_id = ${refOrg.id}::uuid AND user_id = ${auth.user.id}::uuid
        `;
        if (selfMember) {
          throw new GatewayError(
            400,
            "self_referral_forbidden",
            "Cannot use referral code from an organization you belong to",
          );
        }
        referredByOrgId = refOrg.id;
      }
      const created = await createOrgWithWalletInTx(tx, {
        ownerUserId: auth.user.id,
        name: input.name,
        slug: input.slug,
        kind: "TEAM",
        settlementCurrency: input.settlement_currency,
        referredByOrgId,
      });
      const [row] = await tx.unsafe<OrganizationView[]>(
        `SELECT ${ORG_COLUMNS} FROM public.organizations o WHERE o.id = $1::uuid`,
        [created.id],
      );
      return row!;
    });
    return c.json({ organization: org }, 201);
  });

  app.get("/api/v1/orgs/:orgId", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const membership = await requireOrgMember(deps.db, orgId, auth.user.id);
    const [row] = await deps.db.unsafe<OrganizationView[]>(
      `SELECT ${ORG_COLUMNS} FROM public.organizations o WHERE o.id = $1::uuid`,
      [orgId],
    );
    if (!row) throw new GatewayError(404, "organization_not_found", "Organization not found");
    return c.json({ organization: row, role: membership.role });
  });

  app.patch("/api/v1/orgs/:orgId", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const input = await parseJsonBody(c, clientUpdateOrgSchema);

    let currencyChanged = false;
    if (input.settlement_currency !== undefined) {
      const switched = await switchOrganizationCurrency(deps.db, deps.quotaGuard, {
        organizationId: orgId,
        newCurrency: input.settlement_currency,
      });
      currencyChanged = switched.changed;
    }

    let row: OrganizationView | undefined;
    if (input.name !== undefined) {
      const [updated] = await deps.db.unsafe<OrganizationView[]>(
        `UPDATE public.organizations o SET name = $1 WHERE o.id = $2::uuid RETURNING ${ORG_COLUMNS}`,
        [input.name, orgId],
      );
      row = updated;
    } else {
      const [fetched] = await deps.db.unsafe<OrganizationView[]>(
        `SELECT ${ORG_COLUMNS} FROM public.organizations o WHERE o.id = $1::uuid`,
        [orgId],
      );
      row = fetched;
    }
    if (!row) throw new GatewayError(404, "organization_not_found", "Organization not found");
    await writeAuditLog(deps.db, {
      actorUserId: auth.user.id,
      organizationId: orgId,
      action: "organization.update",
      targetType: "organization",
      targetId: orgId,
      payload: { updated_fields: Object.keys(input) },
      ip: getClientIp(c),
    });
    if (currencyChanged) {
      await deps.invalidator.bumpConfigEpoch();
    }
    return c.json({ organization: row });
  });

  app.get("/api/v1/orgs/:orgId/members", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id);
    const rows = await deps.db<OrgMemberView[]>`
      SELECT
        m.organization_id,
        m.user_id,
        m.role,
        u.email,
        u.name,
        to_char(m.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      FROM public.org_members m
      JOIN public.users u ON u.id = m.user_id
      WHERE m.organization_id = ${orgId}::uuid
      ORDER BY m.created_at ASC
    `;
    return c.json({ items: rows });
  });

  app.patch("/api/v1/orgs/:orgId/members/:userId", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const targetUserId = requireUuid(c.req.param("userId"), "userId");
    const input = await parseJsonBody(c, updateOrgMemberRoleInputSchema);
    const updated = await deps.db.begin("isolation level read committed", async (tx) => {
      const [orgRow] = await tx<{ kind: OrganizationKind }[]>`
        SELECT kind FROM public.organizations WHERE id = ${orgId}::uuid FOR SHARE
      `;
      if (!orgRow) throw new GatewayError(404, "organization_not_found", "Organization not found");
      const members = await tx<{ user_id: string; role: OrgMemberRole }[]>`
        SELECT user_id, role
        FROM public.org_members
        WHERE organization_id = ${orgId}::uuid
        FOR UPDATE
      `;
      const actor = members.find((m) => m.user_id === auth.user.id);
      if (!actor) {
        throw new GatewayError(403, "forbidden", "You do not have access to this organization");
      }
      if (actor.role !== "OWNER") {
        throw new GatewayError(403, "forbidden", "Insufficient organization permissions");
      }
      if (orgRow.kind === "PERSONAL") {
        throw new GatewayError(
          400,
          "personal_org_single_owner",
          "Personal organization membership cannot be modified",
        );
      }
      const target = members.find((m) => m.user_id === targetUserId);
      if (!target) throw new GatewayError(404, "member_not_found", "Member not found");
      if (target.role === "OWNER" && input.role !== "OWNER") {
        const ownerCount = members.filter((m) => m.role === "OWNER").length;
        if (ownerCount <= 1) {
          throw new GatewayError(
            409,
            "cannot_demote_sole_owner",
            "Organization must keep an owner",
          );
        }
      }
      const [row] = await tx<OrgMemberView[]>`
        UPDATE public.org_members
        SET role = ${input.role}
        WHERE organization_id = ${orgId}::uuid AND user_id = ${targetUserId}::uuid
        RETURNING
          organization_id,
          user_id,
          role,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      `;
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: orgId,
        action: "org_member.role_update",
        targetType: "org_member",
        targetId: targetUserId,
        payload: { role: input.role },
        ip: getClientIp(c),
      });
      return row!;
    });
    return c.json({ member: updated });
  });

  app.delete("/api/v1/orgs/:orgId/members/:userId", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const targetUserId = requireUuid(c.req.param("userId"), "userId");
    const revokedHashes = await deps.db.begin("isolation level read committed", async (tx) => {
      const [orgRow] = await tx<{ kind: OrganizationKind }[]>`
        SELECT kind FROM public.organizations WHERE id = ${orgId}::uuid FOR SHARE
      `;
      if (!orgRow) throw new GatewayError(404, "organization_not_found", "Organization not found");
      const members = await tx<{ user_id: string; role: OrgMemberRole }[]>`
        SELECT user_id, role
        FROM public.org_members
        WHERE organization_id = ${orgId}::uuid
        FOR UPDATE
      `;
      const actor = members.find((m) => m.user_id === auth.user.id);
      if (!actor) {
        throw new GatewayError(403, "forbidden", "You do not have access to this organization");
      }
      if (orgRow.kind === "PERSONAL") {
        throw new GatewayError(
          400,
          "personal_org_single_owner",
          "Personal organization owner cannot be removed",
        );
      }
      if (actor.role === "MEMBER" && targetUserId !== auth.user.id) {
        throw new GatewayError(
          403,
          "forbidden",
          "Only organization owners or admins can remove members",
        );
      }
      const target = members.find((m) => m.user_id === targetUserId);
      if (!target) throw new GatewayError(404, "member_not_found", "Member not found");
      if (target.role === "OWNER") {
        if (actor.role !== "OWNER") {
          throw new GatewayError(403, "forbidden", "Only an owner can remove another owner");
        }
        const ownerCount = members.filter((m) => m.role === "OWNER").length;
        if (ownerCount <= 1) {
          throw new GatewayError(
            409,
            "cannot_remove_sole_owner",
            "Cannot remove sole organization owner",
          );
        }
      }
      const memberKeys = await tx<{ key_hash: string }[]>`
        SELECT key_hash
        FROM public.api_keys
        WHERE organization_id = ${orgId}::uuid AND member_user_id = ${targetUserId}::uuid
        FOR UPDATE
      `;
      await tx`
        DELETE FROM public.org_members
        WHERE organization_id = ${orgId}::uuid AND user_id = ${targetUserId}::uuid
      `;
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: orgId,
        action: "org_member.remove",
        targetType: "org_member",
        targetId: targetUserId,
        payload: { removed_user_id: targetUserId },
        ip: getClientIp(c),
      });
      return memberKeys.map((row) => row.key_hash);
    });
    if (revokedHashes.length > 0) {
      await deps.invalidator.revokeApiKeyHashes(revokedHashes);
    }
    return c.json({ removed: true });
  });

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
    const [orgRow] = await deps.db<{ kind: OrganizationKind }[]>`
      SELECT kind FROM public.organizations WHERE id = ${orgId}::uuid
    `;
    if (!orgRow) throw new GatewayError(404, "organization_not_found", "Organization not found");
    if (orgRow.kind === "PERSONAL") {
      throw new GatewayError(
        400,
        "personal_org_single_owner",
        "Personal organizations cannot invite additional members",
      );
    }
    const input = await parseJsonBody(c, createOrgInvitationInputSchema);
    if (input.role === "OWNER" && actor.role !== "OWNER") {
      throw new GatewayError(403, "forbidden", "Only owners can invite new owners");
    }
    const token = generateOpaqueToken(32);
    const tokenHash = hashSessionToken(token, deps.config.keyPepper);
    const expiresAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const [invitation] = await deps.db<OrgInvitationView[]>`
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
    return c.json({ invitation: invitation!, token }, 201);
  });

  app.post("/api/v1/invitations/accept", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, acceptOrgInvitationInputSchema);
    const tokenHash = hashSessionToken(input.token, deps.config.keyPepper);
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
        INSERT INTO public.org_members (organization_id, user_id, role)
        VALUES (${inv.organization_id}::uuid, ${auth.user.id}::uuid, ${inv.role})
        ON CONFLICT (organization_id, user_id) DO NOTHING
      `;
      return { organization_id: inv.organization_id, role: inv.role };
    });
    return c.json({ accepted: true, ...accepted });
  });

  registerClientOrgApiKeyRoutes(app, deps);
}
