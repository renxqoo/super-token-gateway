import { switchOrganizationCurrencyInTx, type HydratedOrgBalance } from "@gateway/billing";
import {
  adminCreateOrganizationInputSchema,
  GatewayError,
  updateOrganizationInputSchema,
} from "@gateway/contracts";
import { normalizeCidrList } from "@gateway/runtime";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  buildAuditChanges,
  createSqlUpdateBuilder,
  getClientIp,
  parseJsonBody,
  parseQuery,
  requireUuid,
  sliceCursorPage,
  TS_ISO_US_FMT,
  writeAuditLog,
} from "../http.ts";
import {
  buildOrgAuditDiffEntries,
  formatAdminOrgListItem,
  loadOrgBalancesMap,
  mapOrgRow,
  orgSelectColumns,
  type AdminOrgListRow,
  type RawOrgRow,
} from "../lib/org-queries.ts";
import { createOrgWithWalletInTx } from "../org-provisioning.ts";
import { createSessionMiddleware, hashPassword } from "../security.ts";
import { enqueuePasswordResetInTx } from "./client-password-reset.ts";

const adminOrgsQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    q: z.string().trim().max(120).optional(),
    kind: z.enum(["PERSONAL", "TEAM"]).optional(),
    include_internal: z.enum(["true", "false"]).optional(),
    before_created_at: z.iso.datetime({ offset: true }).optional(),
    before_id: z.uuid().optional(),
  })
  .strict()
  .refine((q) => (q.before_created_at === undefined) === (q.before_id === undefined), {
    message: "before_created_at and before_id must be provided together",
  });

const ORG_COLUMNS_ALIASED = orgSelectColumns("o");
const ORG_COLUMNS_BARE = orgSelectColumns("");

export function registerAdminOrgRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/orgs", requireAdmin, async (c) => {
    const query = parseQuery(c, adminOrgsQuerySchema);
    const searchPattern = query.q ? `%${query.q}%` : null;
    const rawSearch = query.q ?? null;
    const includeInternal = query.include_internal === "true";
    const kindFilter = query.kind ?? null;

    const [rows, [countRow]] = await Promise.all([
      deps.db.unsafe<AdminOrgListRow[]>(
        `SELECT
           ${ORG_COLUMNS_ALIASED},
           ow.user_id AS owner_user_id, ow.email AS owner_email, ow.name AS owner_name,
           to_char(o.created_at AT TIME ZONE 'UTC', '${TS_ISO_US_FMT}') AS cursor_created_at,
           w.cash_atoms::text, w.balance_version::text, w.frozen_debt,
           coalesce((SELECT count(*)::bigint FROM public.org_members m WHERE m.organization_id = o.id), 0)::text AS member_count,
           coalesce((SELECT count(*)::bigint FROM public.enterprise_member_allocations a WHERE a.organization_id = o.id AND a.revoked_at IS NULL AND (a.expires_at IS NULL OR a.expires_at > now())), 0)::text AS active_allocation_count,
           coalesce((SELECT sum(a.allocated_atoms)::bigint FROM public.enterprise_member_allocations a WHERE a.organization_id = o.id AND a.revoked_at IS NULL AND (a.expires_at IS NULL OR a.expires_at > now())), 0)::text AS total_allocated_atoms
         FROM public.organizations o
         JOIN public.wallets w ON w.organization_id = o.id
         LEFT JOIN LATERAL (
           SELECT m.user_id, u.email, u.name
           FROM public.org_members m
           JOIN public.users u ON u.id = m.user_id
           WHERE m.organization_id = o.id AND m.role = 'OWNER'
           ORDER BY m.created_at ASC
           LIMIT 1
         ) ow ON true
         WHERE ($1::boolean OR o.is_internal = false)
           AND ($2::text IS NULL OR o.kind = $2::text)
           AND ($3::text IS NULL OR o.name ILIKE $3::text OR o.slug ILIKE $3::text OR o.id::text = $4::text OR ow.email ILIKE $3::text OR ow.name ILIKE $3::text)
           AND ($5::timestamptz IS NULL OR (o.created_at, o.id) < ($5::timestamptz, $6::uuid))
         ORDER BY o.created_at DESC, o.id DESC
         LIMIT $7`,
        [
          includeInternal,
          kindFilter,
          searchPattern,
          rawSearch,
          query.before_created_at ?? null,
          query.before_id ?? null,
          query.limit + 1,
        ],
      ),
      deps.db<{ total: string }[]>`
        SELECT count(*)::text AS total
        FROM public.organizations o
        JOIN public.wallets w ON w.organization_id = o.id
        LEFT JOIN LATERAL (
          SELECT m.user_id, u.email, u.name
          FROM public.org_members m
          JOIN public.users u ON u.id = m.user_id
          WHERE m.organization_id = o.id AND m.role = 'OWNER'
          ORDER BY m.created_at ASC
          LIMIT 1
        ) ow ON true
        WHERE (${includeInternal}::boolean OR o.is_internal = false)
          AND (${kindFilter}::text IS NULL OR o.kind = ${kindFilter}::text)
          AND (
            ${searchPattern}::text IS NULL
            OR o.name ILIKE ${searchPattern}::text
            OR o.slug ILIKE ${searchPattern}::text
            OR o.id::text = ${rawSearch}::text
            OR ow.email ILIKE ${searchPattern}::text
            OR ow.name ILIKE ${searchPattern}::text
          )
      `,
    ]);

    const page = sliceCursorPage(rows, query.limit, (last) => ({
      before_created_at: last.cursor_created_at,
      before_id: last.id,
    }));
    const balanceMap = await loadOrgBalancesMap(
      deps.db,
      page.items.map((row) => row.id),
    );

    return c.json({
      items: page.items.map((row) => formatAdminOrgListItem(row, balanceMap.get(row.id))),
      next_cursor: page.nextCursor,
      total: Number(countRow?.total ?? "0"),
    });
  });

  app.post("/admin/v1/orgs", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, adminCreateOrganizationInputSchema);
    const ip = getClientIp(c);
    const newOwnerPasswordHash = input.owner_password
      ? await hashPassword(input.owner_password)
      : null;
    const createNewOwner = Boolean(newOwnerPasswordHash) || input.send_activation_email === true;

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      let ownerRow: { id: string; email: string; name: string; role: string } | undefined;
      let ownerCreated = false;

      if (createNewOwner) {
        const displayName = input.owner_name ?? input.owner_email!.split("@")[0] ?? "Customer";
        const [createdUser] = await tx<{ id: string; email: string; name: string; role: string }[]>`
          INSERT INTO public.users (email, email_verified, password_hash, name, role)
          VALUES (${input.owner_email!}, ${Boolean(newOwnerPasswordHash)}, ${newOwnerPasswordHash}, ${displayName}, 'USER')
          ON CONFLICT (email) DO NOTHING
          RETURNING id, email, name, role
        `;
        if (!createdUser) {
          throw new GatewayError(
            409,
            "email_already_registered",
            "A user with this email already exists",
          );
        }
        ownerRow = createdUser;
        ownerCreated = true;
      } else {
        ownerRow = input.owner_user_id
          ? (
              await tx<{ id: string; email: string; name: string; role: string }[]>`
                SELECT id, email, name, role FROM public.users WHERE id = ${input.owner_user_id}::uuid
              `
            )[0]
          : (
              await tx<{ id: string; email: string; name: string; role: string }[]>`
                SELECT id, email, name, role FROM public.users WHERE email = ${input.owner_email!}
              `
            )[0];
        if (!ownerRow) {
          throw new GatewayError(404, "user_not_found", "Specified owner user was not found");
        }
        if (input.kind === "PERSONAL") {
          const [existingPersonal] = await tx<{ id: string }[]>`
            SELECT o.id
            FROM public.organizations o
            JOIN public.org_members m ON m.organization_id = o.id
            WHERE m.user_id = ${ownerRow.id}::uuid AND o.kind = 'PERSONAL'
            LIMIT 1
          `;
          if (existingPersonal) {
            throw new GatewayError(
              409,
              "personal_org_already_exists",
              "This user already has a personal customer account",
            );
          }
        }
      }

      const normalizedCidrs =
        input.allowed_ip_cidrs !== undefined ? normalizeCidrList(input.allowed_ip_cidrs, 128) : [];
      if (input.enforce_ip_allowlist_on_console === true && normalizedCidrs.length === 0) {
        throw new GatewayError(
          400,
          "ip_allowlist_empty",
          "Add at least one allowed IP CIDR before enabling console IP allowlist enforcement",
        );
      }
      const created = await createOrgWithWalletInTx(tx, {
        ownerUserId: ownerRow.id,
        name: input.name,
        slug: input.slug,
        kind: input.kind,
        settlementCurrency: input.settlement_currency,
        customerGroupId: input.customer_group_id ?? null,
        minBalanceAtoms: input.min_balance_atoms,
        maxConcurrency: input.max_concurrency,
        allowedIpCidrs: normalizedCidrs,
        enforceIpAllowlistOnConsole: input.enforce_ip_allowlist_on_console ?? false,
        allowMemberKeyCreation: input.allow_member_key_creation,
        rpmLimit: input.rpm_limit ?? null,
        tpmLimit: input.tpm_limit ?? null,
        isInternal: false,
      });
      const [row] = await tx.unsafe<RawOrgRow[]>(
        `SELECT ${ORG_COLUMNS_BARE} FROM public.organizations WHERE id = $1::uuid`,
        [created.id],
      );
      const activationJob =
        input.send_activation_email === true
          ? await enqueuePasswordResetInTx(tx, deps, {
              userId: ownerRow.id,
              email: ownerRow.email,
              actorUserId: auth.user.id,
              action: "user.admin_activation_invite",
              purpose: "ACCOUNT_ACTIVATION",
              organizationName: input.name,
              ip,
            })
          : null;
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: created.id,
        action: "organization.admin_create",
        targetType: "organization",
        targetId: created.id,
        payload: {
          name: input.name,
          kind: input.kind,
          slug: created.slug,
          owner_user_id: ownerRow.id,
          owner_email: ownerRow.email,
          owner_created: ownerCreated,
          activation_mail_job_id: activationJob?.mailJobId ?? null,
          settlement_currency: input.settlement_currency,
          customer_group_id: input.customer_group_id ?? null,
        },
        ip,
      });
      return {
        organization: mapOrgRow(
          {
            ...row!,
            owner_user_id: ownerRow.id,
            owner_email: ownerRow.email,
            owner_name: ownerRow.name,
          },
          { includeOwner: true },
        ),
        owner_created: ownerCreated,
        owner_user: ownerRow,
        ...(activationJob
          ? {
              activation: {
                mail_job_id: activationJob.mailJobId,
                expires_at: activationJob.expiresAt,
                activation_url: activationJob.actionUrl,
              },
            }
          : {}),
      };
    });

    await deps.invalidator.bumpConfigEpoch();
    return c.json(outcome, 201);
  });

  app.patch("/admin/v1/orgs/:orgId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const input = await parseJsonBody(c, updateOrganizationInputSchema);
    const normalizedCidrs =
      input.allowed_ip_cidrs !== undefined
        ? normalizeCidrList(input.allowed_ip_cidrs, 128)
        : undefined;

    const ip = getClientIp(c);
    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const [orgExists] = await tx<
        {
          id: string;
          kind: "PERSONAL" | "TEAM";
          name: string;
          settlement_currency: string;
          customer_group_id: string | null;
          min_balance_atoms: string;
          max_concurrency: number;
          allowed_ip_cidrs: string[] | null;
          enforce_ip_allowlist_on_console: boolean;
          allow_member_key_creation: boolean;
          rpm_limit: number | null;
          tpm_limit: string | null;
          disabled: boolean;
        }[]
      >`
        SELECT
          id, kind, name, settlement_currency, customer_group_id,
          min_balance_atoms::text, max_concurrency, allowed_ip_cidrs,
          enforce_ip_allowlist_on_console, allow_member_key_creation,
          rpm_limit, tpm_limit::text, disabled
        FROM public.organizations
        WHERE id = ${orgId}::uuid
        FOR UPDATE
      `;
      if (!orgExists) {
        throw new GatewayError(404, "organization_not_found", "Organization not found");
      }
      if (input.allow_member_key_creation !== undefined && orgExists.kind === "PERSONAL") {
        throw new GatewayError(
          400,
          "validation_error",
          "allow_member_key_creation can only be configured for TEAM organizations",
        );
      }

      const update = createSqlUpdateBuilder();
      if (input.name !== undefined) update.set("name", input.name);
      if (input.customer_group_id !== undefined) {
        update.set("customer_group_id", input.customer_group_id);
      }
      if (input.min_balance_atoms !== undefined) {
        update.set("min_balance_atoms", input.min_balance_atoms, "::bigint");
      }
      if (input.max_concurrency !== undefined) update.set("max_concurrency", input.max_concurrency);
      if (normalizedCidrs !== undefined) {
        update.set("allowed_ip_cidrs", normalizedCidrs, "::text[]");
      }
      if (input.enforce_ip_allowlist_on_console !== undefined) {
        update.set("enforce_ip_allowlist_on_console", input.enforce_ip_allowlist_on_console);
      }
      if (input.allow_member_key_creation !== undefined) {
        update.set("allow_member_key_creation", input.allow_member_key_creation);
      }
      if (input.rpm_limit !== undefined) update.set("rpm_limit", input.rpm_limit);
      if (input.tpm_limit !== undefined) {
        update.set(
          "tpm_limit",
          input.tpm_limit !== null ? String(input.tpm_limit) : null,
          "::bigint",
        );
      }
      if (input.disabled !== undefined) update.set("disabled", input.disabled);
      if (update.isEmpty() && input.settlement_currency === undefined) {
        throw new GatewayError(400, "validation_error", "At least one field must be provided");
      }

      const existingCidrs = Array.isArray(orgExists.allowed_ip_cidrs)
        ? orgExists.allowed_ip_cidrs
        : [];
      const nextCidrs = normalizedCidrs ?? existingCidrs;
      const nextEnforce =
        input.enforce_ip_allowlist_on_console ?? orgExists.enforce_ip_allowlist_on_console;
      if (nextEnforce && nextCidrs.length === 0) {
        throw new GatewayError(
          400,
          "ip_allowlist_empty",
          "Add at least one allowed IP CIDR before enabling console IP allowlist enforcement",
        );
      }

      let currencySwitchBefore: string | undefined;
      let currencySwitchAfter: string | undefined;
      let syncSnapshot: HydratedOrgBalance | null = null;
      if (input.settlement_currency !== undefined) {
        const switched = await switchOrganizationCurrencyInTx(tx, {
          organizationId: orgId,
          newCurrency: input.settlement_currency,
        });
        currencySwitchBefore = switched.result.previousCurrency;
        currencySwitchAfter = switched.result.newCurrency;
        syncSnapshot = switched.syncSnapshot;
      }

      const [row] = !update.isEmpty()
        ? await tx.unsafe<RawOrgRow[]>(
            `UPDATE public.organizations
             SET ${update.toSetClause()}
             WHERE id = ${update.addParam(orgId)}::uuid
             RETURNING ${ORG_COLUMNS_BARE}`,
            update.params,
          )
        : await tx.unsafe<RawOrgRow[]>(
            `SELECT ${ORG_COLUMNS_BARE} FROM public.organizations WHERE id = $1::uuid`,
            [orgId],
          );
      if (!row) throw new GatewayError(404, "organization_not_found", "Organization not found");

      const diffEntries = buildOrgAuditDiffEntries(orgExists, input, {
        existingCidrs,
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
          ...(input.settlement_currency !== undefined
            ? { settlement_currency: input.settlement_currency }
            : {}),
        },
        ip,
      });
      return { organization: mapOrgRow(row), syncSnapshot };
    });

    if (outcome.syncSnapshot) {
      await deps.quotaGuard.syncBalance(outcome.syncSnapshot);
    }
    await deps.invalidator.bumpConfigEpoch();
    return c.json({ organization: outcome.organization });
  });
}
