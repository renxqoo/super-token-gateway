import {
  isOrganizationCurrencyLocked,
  revokeActiveMemberAllocationInTx,
  switchOrganizationCurrencyInTx,
  type HydratedOrgBalance,
} from "@gateway/billing";
import {
  createOrganizationInputSchema,
  GatewayError,
  ipCidrListSchema,
  settlementCurrencySchema,
  updateOrgMemberInputSchema,
  type OrganizationView,
  type OrgMemberView,
} from "@gateway/contracts";
import type { OrganizationKind, OrgMemberRole } from "@gateway/db";
import { inCidrs, normalizeCidrList } from "@gateway/runtime";
import type { SQL } from "bun";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  buildAuditChanges,
  createSqlUpdateBuilder,
  DetailedGatewayError,
  getClientIp,
  parseJsonBody,
  requireUuid,
  TS_ISO_FMT,
  writeAuditLog,
} from "../http.ts";
import { createOrgWithWalletInTx, readEnterpriseOnboardingMode } from "../org-provisioning.ts";
import { createSessionMiddleware } from "../security.ts";
import { registerClientOrgApiKeyRoutes } from "./client-org-api-keys.ts";
import { registerClientOrgInvitationRoutes } from "./client-org-invitations.ts";
import { computeEffectiveOrgLimit, loadDefaultOrgRateLimits } from "./rate-limit-overrides.ts";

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
  const [row] = await db<{ role: OrgMemberRole; suspended: boolean }[]>`
    SELECT role, suspended
    FROM public.org_members
    WHERE organization_id = ${organizationId}::uuid AND user_id = ${userId}::uuid
  `;
  if (!row) {
    throw new GatewayError(403, "forbidden", "You do not have access to this organization");
  }
  if (row.suspended) {
    throw new GatewayError(
      403,
      "member_suspended",
      "Your membership in this organization is suspended",
    );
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
    allowed_ip_cidrs: ipCidrListSchema.optional(),
    enforce_ip_allowlist_on_console: z.boolean().optional(),
    allow_member_key_creation: z.boolean().optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.name !== undefined ||
      v.settlement_currency !== undefined ||
      v.allowed_ip_cidrs !== undefined ||
      v.enforce_ip_allowlist_on_console !== undefined ||
      v.allow_member_key_creation !== undefined,
    {
      message: "At least one field must be provided",
    },
  );

type RawOrgRow = Omit<OrganizationView, "tpm_limit" | "allowed_ip_cidrs"> & {
  allowed_ip_cidrs: string[] | null;
  enforce_ip_allowlist_on_console: boolean;
  allow_member_key_creation: boolean;
  rpm_limit: number | null;
  tpm_limit: string | number | null;
  is_internal: boolean;
};

type OrgListRow = RawOrgRow & {
  member_role: OrgMemberRole;
  member_suspended: boolean;
  wallet_available_atoms: string | null;
  alloc_id: string | null;
  alloc_currency: string | null;
  alloc_allocated_atoms: string | null;
  alloc_spent_atoms: string | null;
  alloc_expires_at: string | null;
};

const ORG_COLUMNS = `
  o.id,
  o.name,
  o.slug,
  o.kind,
  o.settlement_currency,
  o.customer_group_id,
  o.referral_code,
  o.referred_by_org_id,
  o.min_balance_atoms::text,
  o.max_concurrency,
  o.allowed_ip_cidrs,
  o.enforce_ip_allowlist_on_console,
  o.allow_member_key_creation,
  o.rpm_limit,
  o.tpm_limit::text AS tpm_limit,
  o.is_internal,
  o.disabled,
  to_char(o.created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at
`;

function mapClientOrgRow(
  row: RawOrgRow,
  defaults?: { readonly defaultOrgRpm: number | null; readonly defaultOrgTpm: number | null },
): OrganizationView {
  const cidrs = Array.isArray(row.allowed_ip_cidrs) ? row.allowed_ip_cidrs : [];
  const tpmLimit =
    row.tpm_limit !== null && row.tpm_limit !== undefined ? Number(row.tpm_limit) : null;
  return {
    ...row,
    allowed_ip_cidrs: cidrs,
    enforce_ip_allowlist_on_console: Boolean(row.enforce_ip_allowlist_on_console),
    allow_member_key_creation: row.allow_member_key_creation !== false,
    rpm_limit: row.rpm_limit ?? null,
    tpm_limit: tpmLimit,
    is_internal: Boolean(row.is_internal),
    ...(defaults
      ? {
          effective_rpm_limit: computeEffectiveOrgLimit(row.rpm_limit, defaults.defaultOrgRpm),
          effective_tpm_limit: computeEffectiveOrgLimit(tpmLimit, defaults.defaultOrgTpm),
        }
      : {}),
  };
}

export function registerClientOrgRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireClient = createSessionMiddleware(deps.db, deps.config, "client");

  app.get("/api/v1/orgs", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const clientIp = getClientIp(c);
    const [rows, defaults, onboardingMode] = await Promise.all([
      deps.db.unsafe<OrgListRow[]>(
        `SELECT
           ${ORG_COLUMNS},
           m.role AS member_role,
           m.suspended AS member_suspended,
           CASE
             WHEN o.kind = 'PERSONAL' OR m.role IN ('OWNER', 'ADMIN') THEN
               CASE
                 WHEN coalesce(w.frozen_debt, false) OR coalesce(w.cash_atoms, 0) < 0 THEN '0'
                 ELSE (
                   coalesce(w.cash_atoms, 0)
                   + coalesce((
                       SELECT sum(g.remaining_atoms)::bigint
                       FROM public.wallet_grants g
                       WHERE g.organization_id = o.id
                         AND g.remaining_atoms > 0
                         AND (g.expires_at IS NULL OR g.expires_at > now())
                     ), 0)
                   + coalesce((
                       SELECT sum(s.remaining_atoms)::bigint
                       FROM public.subscriptions s
                       WHERE s.organization_id = o.id
                         AND s.status = 'ACTIVE'
                         AND s.remaining_atoms > 0
                         AND s.period_end > now()
                     ), 0)
                 )::text
               END
             ELSE NULL
           END AS wallet_available_atoms,
           a.id AS alloc_id,
           a.currency AS alloc_currency,
           a.allocated_atoms::text AS alloc_allocated_atoms,
           a.spent_atoms::text AS alloc_spent_atoms,
           to_char(a.expires_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS alloc_expires_at
         FROM public.organizations o
         JOIN public.org_members m ON m.organization_id = o.id
         LEFT JOIN public.wallets w ON w.organization_id = o.id
         LEFT JOIN public.enterprise_member_allocations a
           ON a.organization_id = o.id
          AND a.user_id = m.user_id
          AND a.revoked_at IS NULL
          AND (a.expires_at IS NULL OR a.expires_at > now())
         WHERE m.user_id = $1::uuid AND m.suspended = false
         ORDER BY (o.kind = 'PERSONAL') DESC, o.created_at ASC`,
        [auth.user.id],
      ),
      loadDefaultOrgRateLimits(deps.db),
      readEnterpriseOnboardingMode(deps.db),
    ]);
    return c.json({
      items: rows.map((row) => {
        const {
          member_role,
          member_suspended,
          wallet_available_atoms,
          alloc_id,
          alloc_currency,
          alloc_allocated_atoms,
          alloc_spent_atoms,
          alloc_expires_at,
          ...rawOrg
        } = row;
        const mapped = mapClientOrgRow(rawOrg, defaults);
        const cidrs = mapped.allowed_ip_cidrs ?? [];
        const ipAllowlistEnabled =
          Boolean(mapped.enforce_ip_allowlist_on_console) && cidrs.length > 0;
        const currentIpAllowed =
          !ipAllowlistEnabled || (clientIp !== null && inCidrs(clientIp, cidrs));
        const redactForMember = mapped.kind === "TEAM" && member_role === "MEMBER";
        const exposedOrg = redactForMember
          ? {
              ...mapped,
              allowed_ip_cidrs: [],
              referral_code: null,
            }
          : mapped;
        const myAllocation =
          mapped.kind === "TEAM" &&
          alloc_id &&
          alloc_currency &&
          alloc_allocated_atoms !== null &&
          alloc_spent_atoms !== null
            ? (() => {
                const allocated = BigInt(alloc_allocated_atoms);
                const spent = BigInt(alloc_spent_atoms);
                const remaining = allocated > spent ? allocated - spent : 0n;
                const overspent = spent > allocated ? spent - allocated : 0n;
                return {
                  id: alloc_id,
                  currency: alloc_currency,
                  allocated_atoms: allocated.toString(),
                  spent_atoms: spent.toString(),
                  remaining_atoms: remaining.toString(),
                  overspent_atoms: overspent.toString(),
                  expires_at: alloc_expires_at ?? null,
                };
              })()
            : null;
        return {
          ...exposedOrg,
          member_role,
          member_suspended,
          ip_allowlist_enabled: ipAllowlistEnabled,
          current_ip_allowed: currentIpAllowed,
          wallet_available_atoms: redactForMember ? null : (wallet_available_atoms ?? "0"),
          my_allocation: myAllocation,
        };
      }),
      request_ip: clientIp,
      enterprise_onboarding_mode: onboardingMode,
    });
  });

  app.post("/api/v1/orgs", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const mode = await readEnterpriseOnboardingMode(deps.db);
    if (mode === "ADMIN_ONLY") {
      throw new GatewayError(
        403,
        "enterprise_self_service_disabled",
        "Enterprise onboarding is currently managed directly by platform administrators",
      );
    }
    if (mode === "APPROVAL") {
      throw new GatewayError(
        403,
        "enterprise_approval_required",
        "Enterprise accounts require administrator approval; submit an enterprise application instead",
      );
    }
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
      const [row] = await tx.unsafe<RawOrgRow[]>(
        `SELECT ${ORG_COLUMNS} FROM public.organizations o WHERE o.id = $1::uuid`,
        [created.id],
      );
      return mapClientOrgRow(row!);
    });
    return c.json({ organization: org }, 201);
  });

  app.get("/api/v1/orgs/:orgId", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const membership = await requireOrgMember(deps.db, orgId, auth.user.id);
    const [[row], defaults, currencyLocked] = await Promise.all([
      deps.db.unsafe<RawOrgRow[]>(
        `SELECT ${ORG_COLUMNS}, ref.name AS referred_by_org_name, ref.slug AS referred_by_org_slug
         FROM public.organizations o
         LEFT JOIN public.organizations ref ON ref.id = o.referred_by_org_id
         WHERE o.id = $1::uuid`,
        [orgId],
      ),
      loadDefaultOrgRateLimits(deps.db),
      isOrganizationCurrencyLocked(deps.db, orgId),
    ]);
    if (!row) throw new GatewayError(404, "organization_not_found", "Organization not found");
    const mapped = mapClientOrgRow(row, defaults);
    const clientIp = getClientIp(c);
    const cidrs = mapped.allowed_ip_cidrs ?? [];
    const ipAllowlistEnabled = Boolean(mapped.enforce_ip_allowlist_on_console) && cidrs.length > 0;
    const currentIpAllowed = !ipAllowlistEnabled || (clientIp !== null && inCidrs(clientIp, cidrs));
    const organization =
      mapped.kind === "TEAM" && membership.role === "MEMBER"
        ? {
            ...mapped,
            allowed_ip_cidrs: [],
            referral_code: null,
          }
        : mapped;
    return c.json({
      organization,
      role: membership.role,
      request_ip: clientIp,
      currency_locked: currencyLocked,
      ip_allowlist_enabled: ipAllowlistEnabled,
      current_ip_allowed: currentIpAllowed,
    });
  });

  app.patch("/api/v1/orgs/:orgId", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const input = await parseJsonBody(c, clientUpdateOrgSchema);
    const clientIp = getClientIp(c);
    const normalizedCidrs =
      input.allowed_ip_cidrs !== undefined
        ? normalizeCidrList(input.allowed_ip_cidrs, 128)
        : undefined;

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const [existing] = await tx<
        {
          id: string;
          kind: OrganizationKind;
          name: string;
          allowed_ip_cidrs: string[] | null;
          enforce_ip_allowlist_on_console: boolean;
          allow_member_key_creation: boolean;
        }[]
      >`
        SELECT
          id,
          kind,
          name,
          allowed_ip_cidrs,
          enforce_ip_allowlist_on_console,
          allow_member_key_creation
        FROM public.organizations
        WHERE id = ${orgId}::uuid
        FOR UPDATE
      `;
      if (!existing)
        throw new GatewayError(404, "organization_not_found", "Organization not found");

      const currentCidrs = Array.isArray(existing.allowed_ip_cidrs)
        ? existing.allowed_ip_cidrs
        : [];
      const nextCidrs = normalizedCidrs !== undefined ? normalizedCidrs : currentCidrs;
      const nextEnforce =
        input.enforce_ip_allowlist_on_console !== undefined
          ? input.enforce_ip_allowlist_on_console
          : existing.enforce_ip_allowlist_on_console;

      if (nextEnforce && nextCidrs.length === 0) {
        throw new DetailedGatewayError(
          400,
          "ip_allowlist_empty",
          "Add at least one allowed IP CIDR before enabling console IP allowlist enforcement",
          { client_ip: clientIp },
        );
      }
      if (nextEnforce && nextCidrs.length > 0 && (!clientIp || !inCidrs(clientIp, nextCidrs))) {
        throw new DetailedGatewayError(
          400,
          "ip_allowlist_self_lockout",
          "Current client IP must match allowed_ip_cidrs before enabling console IP allowlist enforcement",
          { client_ip: clientIp },
        );
      }

      let currencyChanged = false;
      let currencySwitchBefore: string | undefined;
      let currencySwitchAfter: string | undefined;
      let syncSnapshot: HydratedOrgBalance | null = null;
      if (input.settlement_currency !== undefined) {
        const switched = await switchOrganizationCurrencyInTx(tx, {
          organizationId: orgId,
          newCurrency: input.settlement_currency,
        });
        currencyChanged = switched.result.changed;
        currencySwitchBefore = switched.result.previousCurrency;
        currencySwitchAfter = switched.result.newCurrency;
        syncSnapshot = switched.syncSnapshot;
      }

      const update = createSqlUpdateBuilder();
      if (input.name !== undefined) update.set("name", input.name);
      if (normalizedCidrs !== undefined) {
        update.set("allowed_ip_cidrs", normalizedCidrs, "::text[]");
      }
      if (input.enforce_ip_allowlist_on_console !== undefined) {
        update.set("enforce_ip_allowlist_on_console", input.enforce_ip_allowlist_on_console);
      }
      if (input.allow_member_key_creation !== undefined && existing.kind === "TEAM") {
        update.set("allow_member_key_creation", input.allow_member_key_creation);
      }

      let fetched: RawOrgRow | undefined;
      if (!update.isEmpty()) {
        const orgIdParam = update.addParam(orgId);
        const [updated] = await tx.unsafe<RawOrgRow[]>(
          `UPDATE public.organizations o
           SET ${update.toSetClause()}
           WHERE o.id = ${orgIdParam}::uuid
           RETURNING ${ORG_COLUMNS}`,
          update.params,
        );
        fetched = updated;
      } else {
        const [current] = await tx.unsafe<RawOrgRow[]>(
          `SELECT ${ORG_COLUMNS} FROM public.organizations o WHERE o.id = $1::uuid`,
          [orgId],
        );
        fetched = current;
      }
      if (!fetched) throw new GatewayError(404, "organization_not_found", "Organization not found");
      const diffEntries: [string, unknown, unknown][] = [];
      if (input.name !== undefined) diffEntries.push(["name", existing.name, input.name]);
      if (currencySwitchBefore !== undefined && currencySwitchAfter !== undefined) {
        diffEntries.push(["settlement_currency", currencySwitchBefore, currencySwitchAfter]);
      }
      if (normalizedCidrs !== undefined) {
        diffEntries.push(["allowed_ip_cidrs", currentCidrs, normalizedCidrs]);
      }
      if (input.enforce_ip_allowlist_on_console !== undefined) {
        diffEntries.push([
          "enforce_ip_allowlist_on_console",
          existing.enforce_ip_allowlist_on_console,
          input.enforce_ip_allowlist_on_console,
        ]);
      }
      if (input.allow_member_key_creation !== undefined && existing.kind === "TEAM") {
        diffEntries.push([
          "allow_member_key_creation",
          existing.allow_member_key_creation,
          input.allow_member_key_creation,
        ]);
      }
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: orgId,
        action: "organization.update",
        targetType: "organization",
        targetId: orgId,
        payload: {
          updated_fields: Object.keys(input),
          changes: buildAuditChanges(diffEntries),
        },
        ip: clientIp,
      });
      return { row: fetched, currencyChanged, syncSnapshot };
    });

    if (outcome.syncSnapshot) {
      await deps.quotaGuard.syncBalance(outcome.syncSnapshot);
    }
    if (
      outcome.currencyChanged ||
      normalizedCidrs !== undefined ||
      input.enforce_ip_allowlist_on_console !== undefined
    ) {
      await deps.invalidator.bumpConfigEpoch();
    }
    const defaults = await loadDefaultOrgRateLimits(deps.db);
    return c.json({ organization: mapClientOrgRow(outcome.row, defaults), request_ip: clientIp });
  });

  app.get("/api/v1/orgs/:orgId/members", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const rows = await deps.db<OrgMemberView[]>`
      SELECT
        m.organization_id,
        m.user_id,
        m.role,
        m.suspended,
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
    const input = await parseJsonBody(c, updateOrgMemberInputSchema);
    const ip = getClientIp(c);

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const [orgRow] = await tx<{ kind: OrganizationKind }[]>`
        SELECT kind FROM public.organizations WHERE id = ${orgId}::uuid FOR SHARE
      `;
      if (!orgRow) throw new GatewayError(404, "organization_not_found", "Organization not found");
      const members = await tx<{ user_id: string; role: OrgMemberRole; suspended: boolean }[]>`
        SELECT user_id, role, suspended
        FROM public.org_members
        WHERE organization_id = ${orgId}::uuid
        FOR UPDATE
      `;
      const actor = members.find((m) => m.user_id === auth.user.id);
      if (!actor) {
        throw new GatewayError(403, "forbidden", "You do not have access to this organization");
      }
      if (actor.suspended) {
        throw new GatewayError(
          403,
          "member_suspended",
          "Your membership in this organization is suspended",
        );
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

      if (input.role !== undefined && actor.role !== "OWNER") {
        throw new GatewayError(
          403,
          "forbidden",
          "Only organization owners can change member roles",
        );
      }
      if (input.suspended !== undefined) {
        if (actor.role === "MEMBER") {
          throw new GatewayError(
            403,
            "forbidden",
            "Only organization owners or admins can suspend members",
          );
        }
        if (targetUserId === auth.user.id) {
          throw new GatewayError(400, "cannot_suspend_self", "You cannot suspend yourself");
        }
        if (target.role === "OWNER" && actor.role !== "OWNER") {
          throw new GatewayError(403, "forbidden", "Only an owner can suspend another owner");
        }
      }

      const nextRole = input.role ?? target.role;
      const nextSuspended = input.suspended ?? target.suspended;
      const activeOwnerCount = members.filter(
        (m) => m.role === "OWNER" && !m.suspended && m.user_id !== targetUserId,
      ).length;
      const targetRemainsActiveOwner = nextRole === "OWNER" && !nextSuspended;
      if (
        target.role === "OWNER" &&
        !target.suspended &&
        !targetRemainsActiveOwner &&
        activeOwnerCount < 1
      ) {
        throw new GatewayError(
          409,
          "cannot_demote_sole_owner",
          "Organization must keep at least one active owner",
        );
      }

      const [row] = await tx<OrgMemberView[]>`
        UPDATE public.org_members
        SET role = ${nextRole}, suspended = ${nextSuspended}
        WHERE organization_id = ${orgId}::uuid AND user_id = ${targetUserId}::uuid
        RETURNING
          organization_id,
          user_id,
          role,
          suspended,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      `;
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: orgId,
        action:
          input.suspended !== undefined && input.role === undefined
            ? input.suspended
              ? "org_member.suspend"
              : "org_member.unsuspend"
            : "org_member.role_update",
        targetType: "org_member",
        targetId: targetUserId,
        payload: {
          role: nextRole,
          suspended: nextSuspended,
        },
        ip,
      });
      return { member: row!, suspendedChanged: nextSuspended !== target.suspended };
    });

    if (outcome.suspendedChanged) {
      await deps.invalidator.bumpConfigEpoch();
    }
    return c.json({ member: outcome.member });
  });

  app.delete("/api/v1/orgs/:orgId/members/:userId", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const targetUserId = requireUuid(c.req.param("userId"), "userId");
    const ip = getClientIp(c);

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const [orgRow] = await tx<{ kind: OrganizationKind }[]>`
        SELECT kind FROM public.organizations WHERE id = ${orgId}::uuid FOR SHARE
      `;
      if (!orgRow) throw new GatewayError(404, "organization_not_found", "Organization not found");
      const members = await tx<{ user_id: string; role: OrgMemberRole; suspended: boolean }[]>`
        SELECT user_id, role, suspended
        FROM public.org_members
        WHERE organization_id = ${orgId}::uuid
        FOR UPDATE
      `;
      const actor = members.find((m) => m.user_id === auth.user.id);
      if (!actor) {
        throw new GatewayError(403, "forbidden", "You do not have access to this organization");
      }
      if (actor.suspended) {
        throw new GatewayError(
          403,
          "member_suspended",
          "Your membership in this organization is suspended",
        );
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
        const remainingActiveOwners = members.filter(
          (m) => m.role === "OWNER" && !m.suspended && m.user_id !== targetUserId,
        ).length;
        if (remainingActiveOwners < 1) {
          throw new GatewayError(
            409,
            "cannot_remove_sole_owner",
            "Cannot remove sole active organization owner",
          );
        }
      }
      const memberKeys = await tx<{ key_hash: string }[]>`
        UPDATE public.api_keys
        SET enabled = false, revoked_at = COALESCE(revoked_at, now())
        WHERE organization_id = ${orgId}::uuid AND member_user_id = ${targetUserId}::uuid
        RETURNING key_hash
      `;
      const revokedAlloc = await revokeActiveMemberAllocationInTx(tx, {
        organizationId: orgId,
        userId: targetUserId,
        actorUserId: auth.user.id,
        reason: "member_removed",
      });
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
        payload: {
          removed_user_id: targetUserId,
          allocation_revoked: revokedAlloc.revoked,
          revoked_keys_count: memberKeys.length,
        },
        ip,
      });
      return {
        revokedHashes: memberKeys.map((row) => row.key_hash),
        allocationSnapshot: revokedAlloc.snapshot,
      };
    });

    if (outcome.allocationSnapshot) {
      await deps.quotaGuard.syncMemberAllocation(outcome.allocationSnapshot);
    }
    if (outcome.revokedHashes.length > 0) {
      await deps.invalidator.revokeApiKeyHashes(outcome.revokedHashes);
    } else {
      await deps.invalidator.bumpConfigEpoch();
    }
    return c.json({ removed: true });
  });

  registerClientOrgInvitationRoutes(app, deps);
  registerClientOrgApiKeyRoutes(app, deps);
}
