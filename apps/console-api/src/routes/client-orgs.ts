import { switchOrganizationCurrency } from "@gateway/billing";
import {
  acceptOrgInvitationInputSchema,
  createApiKeyInputSchema,
  createOrganizationInputSchema,
  createOrgInvitationInputSchema,
  GatewayError,
  settlementCurrencySchema,
  updateApiKeyInputSchema,
  updateOrgMemberRoleInputSchema,
  type ApiKeyView,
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
import {
  createSessionMiddleware,
  generateApiKey,
  generateOpaqueToken,
  hashApiKey,
  hashSessionToken,
} from "../security.ts";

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

type ApiKeyRow = ApiKeyView & {
  key_hash?: string | undefined;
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

const API_KEY_COLUMNS = `
  id,
  organization_id,
  created_by_user_id,
  member_user_id,
  name,
  key_prefix,
  allowed_models,
  tags,
  rpm_limit,
  tpm_limit::bigint AS tpm_limit,
  max_concurrency,
  spend_limit_atoms::text,
  spend_limit_window,
  enabled,
  to_char(expires_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS expires_at,
  to_char(last_used_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS last_used_at,
  to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at
`;

function mapApiKeyRow(row: Record<string, unknown>): ApiKeyView {
  const rawTpm = row.tpm_limit;
  return {
    id: String(row.id),
    organization_id: String(row.organization_id),
    created_by_user_id: row.created_by_user_id ? String(row.created_by_user_id) : null,
    member_user_id: row.member_user_id ? String(row.member_user_id) : null,
    name: String(row.name),
    key_prefix: String(row.key_prefix),
    allowed_models: Array.isArray(row.allowed_models)
      ? row.allowed_models.map((item) => String(item))
      : null,
    tags: Array.isArray(row.tags) ? row.tags.map((item) => String(item)) : [],
    rpm_limit: typeof row.rpm_limit === "number" ? row.rpm_limit : null,
    tpm_limit: rawTpm !== null && rawTpm !== undefined ? Number(rawTpm) : null,
    max_concurrency: typeof row.max_concurrency === "number" ? row.max_concurrency : null,
    spend_limit_atoms:
      row.spend_limit_atoms !== null && row.spend_limit_atoms !== undefined
        ? String(row.spend_limit_atoms)
        : null,
    spend_limit_window: (row.spend_limit_window as ApiKeyView["spend_limit_window"]) ?? null,
    enabled: Boolean(row.enabled),
    expires_at: row.expires_at ? String(row.expires_at) : null,
    last_used_at: row.last_used_at ? String(row.last_used_at) : null,
    created_at: String(row.created_at),
  };
}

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
    await deps.db.begin("isolation level read committed", async (tx) => {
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
    });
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

  app.get("/api/v1/orgs/:orgId/api-keys", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id);
    const rows = await deps.db.unsafe<Record<string, unknown>[]>(
      `SELECT ${API_KEY_COLUMNS}
       FROM public.api_keys
       WHERE organization_id = $1::uuid
       ORDER BY created_at DESC`,
      [orgId],
    );
    return c.json({ items: rows.map(mapApiKeyRow) });
  });

  app.post("/api/v1/orgs/:orgId/api-keys", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const actor = await requireOrgMember(deps.db, orgId, auth.user.id);
    const input = await parseJsonBody(c, createApiKeyInputSchema);
    const memberUserId = input.member_user_id ?? null;
    if (memberUserId !== null) {
      if (actor.role === "MEMBER" && memberUserId !== auth.user.id) {
        throw new GatewayError(
          403,
          "forbidden",
          "Members can only bind API keys to their own user account",
        );
      }
      const [member] = await deps.db<{ user_id: string }[]>`
        SELECT user_id
        FROM public.org_members
        WHERE organization_id = ${orgId}::uuid AND user_id = ${memberUserId}::uuid
      `;
      if (!member) {
        throw new GatewayError(
          400,
          "member_not_found",
          "member_user_id must belong to this organization",
        );
      }
    }
    const { secretKey, keyPrefix } = generateApiKey();
    const keyHash = hashApiKey(secretKey, deps.config.keyPepper);
    const ip = getClientIp(c);
    const createdRow = await deps.db.begin("isolation level read committed", async (tx) => {
      const [row] = await tx.unsafe<Record<string, unknown>[]>(
        `INSERT INTO public.api_keys (
           organization_id, created_by_user_id, member_user_id, name, key_prefix, key_hash,
           allowed_models, tags, rpm_limit, tpm_limit, max_concurrency,
           spend_limit_atoms, spend_limit_window, expires_at
         )
         VALUES (
           $1::uuid, $2::uuid, $3::uuid, $4, $5, $6,
           $7::text[], $8::text[], $9, $10::bigint, $11,
           $12::bigint, $13, $14::timestamptz
         )
         RETURNING ${API_KEY_COLUMNS}`,
        [
          orgId,
          auth.user.id,
          memberUserId,
          input.name,
          keyPrefix,
          keyHash,
          input.allowed_models ?? null,
          input.tags ?? [],
          input.rpm_limit ?? null,
          input.tpm_limit !== undefined && input.tpm_limit !== null
            ? String(input.tpm_limit)
            : null,
          input.max_concurrency ?? null,
          input.spend_limit_atoms ?? null,
          input.spend_limit_window ?? null,
          input.expires_at ?? null,
        ],
      );
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: orgId,
        action: "api_key.create",
        targetType: "api_key",
        targetId: String(row!.id),
        payload: {
          name: input.name,
          key_prefix: keyPrefix,
          member_user_id: memberUserId,
          tags: input.tags ?? [],
        },
        ip,
      });
      return row!;
    });
    return c.json({ api_key: mapApiKeyRow(createdRow), secret_key: secretKey }, 201);
  });

  app.patch("/api/v1/orgs/:orgId/api-keys/:keyId", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const keyId = requireUuid(c.req.param("keyId"), "keyId");
    const input = await parseJsonBody(c, updateApiKeyInputSchema);

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const actor = await requireOrgMember(tx, orgId, auth.user.id);
      const [existing] = await tx<
        {
          id: string;
          created_by_user_id: string | null;
          key_hash: string;
          enabled: boolean;
          spend_limit_atoms: string | null;
          spend_limit_window: ApiKeyView["spend_limit_window"];
        }[]
      >`
        SELECT id, created_by_user_id, key_hash, enabled, spend_limit_atoms::text, spend_limit_window
        FROM public.api_keys
        WHERE id = ${keyId}::uuid AND organization_id = ${orgId}::uuid
        FOR UPDATE
      `;
      if (!existing) throw new GatewayError(404, "api_key_not_found", "API key not found");
      if (actor.role === "MEMBER" && existing.created_by_user_id !== auth.user.id) {
        throw new GatewayError(403, "forbidden", "Members can only update their own API keys");
      }
      if (input.enabled === true && !existing.enabled) {
        throw new GatewayError(409, "api_key_revoked", "Revoked API keys cannot be re-enabled");
      }

      const nextSpendAtoms =
        input.spend_limit_atoms !== undefined
          ? input.spend_limit_atoms
          : existing.spend_limit_atoms;
      const nextSpendWindow =
        input.spend_limit_window !== undefined
          ? input.spend_limit_window
          : existing.spend_limit_window;
      if (nextSpendAtoms !== null && !nextSpendWindow) {
        throw new GatewayError(
          400,
          "validation_error",
          "spend_limit_window is required when spend_limit_atoms is set",
        );
      }

      const sets: string[] = [];
      const params: unknown[] = [];
      const push = (column: string, value: unknown, cast = "") => {
        params.push(value);
        sets.push(`${column} = $${params.length}${cast}`);
      };
      if (input.name !== undefined) push("name", input.name);
      if (input.member_user_id !== undefined) {
        if (input.member_user_id !== null) {
          if (actor.role === "MEMBER" && input.member_user_id !== auth.user.id) {
            throw new GatewayError(
              403,
              "forbidden",
              "Members can only bind API keys to their own user account",
            );
          }
          const [member] = await tx<{ user_id: string }[]>`
            SELECT user_id
            FROM public.org_members
            WHERE organization_id = ${orgId}::uuid AND user_id = ${input.member_user_id}::uuid
          `;
          if (!member) {
            throw new GatewayError(
              400,
              "member_not_found",
              "member_user_id must belong to this organization",
            );
          }
        }
        push("member_user_id", input.member_user_id, "::uuid");
      }
      if (input.allowed_models !== undefined)
        push("allowed_models", input.allowed_models, "::text[]");
      if (input.tags !== undefined) push("tags", input.tags, "::text[]");
      if (input.rpm_limit !== undefined) push("rpm_limit", input.rpm_limit);
      if (input.tpm_limit !== undefined) {
        push("tpm_limit", input.tpm_limit !== null ? String(input.tpm_limit) : null, "::bigint");
      }
      if (input.max_concurrency !== undefined) push("max_concurrency", input.max_concurrency);
      if (input.spend_limit_atoms !== undefined) {
        push("spend_limit_atoms", input.spend_limit_atoms, "::bigint");
      }
      if (input.spend_limit_window !== undefined)
        push("spend_limit_window", input.spend_limit_window);
      if (input.enabled !== undefined) push("enabled", input.enabled);
      if (input.expires_at !== undefined) push("expires_at", input.expires_at, "::timestamptz");

      if (sets.length === 0) {
        throw new GatewayError(400, "validation_error", "At least one updatable field is required");
      }
      params.push(keyId, orgId);
      const [updated] = await tx.unsafe<Record<string, unknown>[]>(
        `UPDATE public.api_keys
         SET ${sets.join(", ")}
         WHERE id = $${params.length - 1}::uuid AND organization_id = $${params.length}::uuid
         RETURNING ${API_KEY_COLUMNS}`,
        params,
      );
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: orgId,
        action: "api_key.update",
        targetType: "api_key",
        targetId: keyId,
        payload: { updated_fields: Object.keys(input) },
        ip: getClientIp(c),
      });
      return { updated: updated!, keyHash: existing.key_hash };
    });
    if (input.enabled === false) {
      await deps.invalidator.revokeApiKeyHashes([outcome.keyHash]);
    } else {
      await deps.invalidator.bumpConfigEpoch();
    }
    return c.json({ api_key: mapApiKeyRow(outcome.updated) });
  });

  app.delete("/api/v1/orgs/:orgId/api-keys/:keyId", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const keyId = requireUuid(c.req.param("keyId"), "keyId");

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const actor = await requireOrgMember(tx, orgId, auth.user.id);
      const [existing] = await tx<
        { id: string; created_by_user_id: string | null; key_hash: string }[]
      >`
        SELECT id, created_by_user_id, key_hash
        FROM public.api_keys
        WHERE id = ${keyId}::uuid AND organization_id = ${orgId}::uuid
        FOR UPDATE
      `;
      if (!existing) throw new GatewayError(404, "api_key_not_found", "API key not found");
      if (actor.role === "MEMBER" && existing.created_by_user_id !== auth.user.id) {
        throw new GatewayError(403, "forbidden", "Members can only revoke their own API keys");
      }

      const [revoked] = await tx.unsafe<ApiKeyRow[]>(
        `UPDATE public.api_keys
         SET enabled = false
         WHERE id = $1::uuid AND organization_id = $2::uuid
         RETURNING ${API_KEY_COLUMNS}`,
        [keyId, orgId],
      );
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: orgId,
        action: "api_key.revoke",
        targetType: "api_key",
        targetId: keyId,
        payload: { api_key_id: keyId },
        ip: getClientIp(c),
      });
      return { revoked: revoked!, keyHash: existing.key_hash };
    });
    await deps.invalidator.revokeApiKeyHashes([outcome.keyHash]);
    return c.json({
      revoked: true,
      api_key: mapApiKeyRow(outcome.revoked as unknown as Record<string, unknown>),
    });
  });
}
