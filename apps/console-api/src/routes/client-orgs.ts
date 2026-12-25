import {
  isOrganizationCurrencyLocked,
  switchOrganizationCurrencyInTx,
  type HydratedOrgBalance,
} from "@gateway/billing";
import {
  createOrganizationInputSchema,
  GatewayError,
  ipCidrListSchema,
  settlementCurrencySchema,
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
import {
  buildOrgAuditDiffEntries,
  formatOrgMemberAllocationSummary,
  loadDefaultOrgRateLimits,
  loadOrgBalancesMap,
  mapOrgRow,
  orgSelectColumns,
  type RawOrgRow,
} from "../lib/org-queries.ts";
import { createOrgWithWalletInTx, readEnterpriseOnboardingMode } from "../org-provisioning.ts";
import { createSessionMiddleware } from "../security.ts";
import { registerClientOrgApiKeyRoutes } from "./client-org-api-keys.ts";
import { registerClientOrgInvitationRoutes } from "./client-org-invitations.ts";
import { registerClientOrgMemberRoutes } from "./client-org-members.ts";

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
    { message: "At least one field must be provided" },
  );

type OrgListRow = RawOrgRow & {
  member_role: OrgMemberRole;
  member_suspended: boolean;
  alloc_id: string | null;
  alloc_currency: string | null;
  alloc_allocated_atoms: string | null;
  alloc_spent_atoms: string | null;
  alloc_expires_at: string | null;
};

const ORG_COLUMNS = orgSelectColumns("o");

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
           a.id AS alloc_id,
           a.currency AS alloc_currency,
           a.allocated_atoms::text AS alloc_allocated_atoms,
           a.spent_atoms::text AS alloc_spent_atoms,
           to_char(a.expires_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS alloc_expires_at
         FROM public.organizations o
         JOIN public.org_members m ON m.organization_id = o.id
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

    const balanceOrgIds = rows
      .filter(
        (row) =>
          row.kind === "PERSONAL" || row.member_role === "OWNER" || row.member_role === "ADMIN",
      )
      .map((row) => row.id);
    const balanceMap = await loadOrgBalancesMap(deps.db, balanceOrgIds);

    return c.json({
      items: rows.map((row) => {
        const mapped = mapOrgRow(row, { defaults });
        const cidrs = mapped.allowed_ip_cidrs ?? [];
        const ipAllowlistEnabled =
          Boolean(mapped.enforce_ip_allowlist_on_console) && cidrs.length > 0;
        const currentIpAllowed =
          !ipAllowlistEnabled || (clientIp !== null && inCidrs(clientIp, cidrs));
        const redactForMember = mapped.kind === "TEAM" && row.member_role === "MEMBER";
        const exposedOrg = redactForMember
          ? { ...mapped, allowed_ip_cidrs: [], referral_code: null }
          : mapped;
        return {
          ...exposedOrg,
          member_role: row.member_role,
          member_suspended: row.member_suspended,
          ip_allowlist_enabled: ipAllowlistEnabled,
          current_ip_allowed: currentIpAllowed,
          wallet_available_atoms: redactForMember
            ? null
            : (balanceMap.get(mapped.id)?.exactAvailAtoms.toString() ?? "0"),
          my_allocation:
            mapped.kind === "TEAM"
              ? formatOrgMemberAllocationSummary({
                  id: row.alloc_id,
                  currency: row.alloc_currency,
                  allocatedAtoms: row.alloc_allocated_atoms,
                  spentAtoms: row.alloc_spent_atoms,
                  expiresAt: row.alloc_expires_at,
                })
              : null,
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
        if (!refOrg || refOrg.disabled) {
          throw new GatewayError(400, "invalid_referral_code", "Referral code is invalid");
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
      return mapOrgRow(row!);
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
    const mapped = mapOrgRow(row, { defaults });
    const clientIp = getClientIp(c);
    const cidrs = mapped.allowed_ip_cidrs ?? [];
    const ipAllowlistEnabled = Boolean(mapped.enforce_ip_allowlist_on_console) && cidrs.length > 0;
    const currentIpAllowed = !ipAllowlistEnabled || (clientIp !== null && inCidrs(clientIp, cidrs));
    const organization =
      mapped.kind === "TEAM" && membership.role === "MEMBER"
        ? { ...mapped, allowed_ip_cidrs: [], referral_code: null }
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
        SELECT id, kind, name, allowed_ip_cidrs, enforce_ip_allowlist_on_console, allow_member_key_creation
        FROM public.organizations WHERE id = ${orgId}::uuid FOR UPDATE
      `;
      if (!existing)
        throw new GatewayError(404, "organization_not_found", "Organization not found");
      if (input.allow_member_key_creation !== undefined && existing.kind === "PERSONAL") {
        throw new GatewayError(
          400,
          "validation_error",
          "allow_member_key_creation can only be configured for TEAM organizations",
        );
      }

      const currentCidrs = Array.isArray(existing.allowed_ip_cidrs)
        ? existing.allowed_ip_cidrs
        : [];
      const nextCidrs = normalizedCidrs ?? currentCidrs;
      const nextEnforce =
        input.enforce_ip_allowlist_on_console ?? existing.enforce_ip_allowlist_on_console;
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
      if (input.allow_member_key_creation !== undefined) {
        update.set("allow_member_key_creation", input.allow_member_key_creation);
      }

      const [fetched] = !update.isEmpty()
        ? await tx.unsafe<RawOrgRow[]>(
            `UPDATE public.organizations o
             SET ${update.toSetClause()}
             WHERE o.id = ${update.addParam(orgId)}::uuid
             RETURNING ${ORG_COLUMNS}`,
            update.params,
          )
        : await tx.unsafe<RawOrgRow[]>(
            `SELECT ${ORG_COLUMNS} FROM public.organizations o WHERE o.id = $1::uuid`,
            [orgId],
          );
      if (!fetched) throw new GatewayError(404, "organization_not_found", "Organization not found");

      const diffEntries = buildOrgAuditDiffEntries(existing, input, {
        existingCidrs: currentCidrs,
        normalizedCidrs,
        currencySwitchBefore,
        currencySwitchAfter,
      });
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
    return c.json({
      organization: mapOrgRow(outcome.row, { defaults }),
      request_ip: clientIp,
    });
  });

  registerClientOrgMemberRoutes(app, deps);
  registerClientOrgInvitationRoutes(app, deps);
  registerClientOrgApiKeyRoutes(app, deps);
}
