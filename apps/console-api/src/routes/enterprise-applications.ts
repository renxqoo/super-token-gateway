import { grantCreditInTx, type HydratedOrgBalance } from "@gateway/billing";
import {
  approveEnterpriseApplicationInputSchema,
  createEnterpriseApplicationInputSchema,
  enterpriseApplicationStatusSchema,
  GatewayError,
  rejectEnterpriseApplicationInputSchema,
  type EnterpriseApplicationView,
  type OrganizationView,
} from "@gateway/contracts";
import { fastUuidV7 } from "@gateway/db";
import type { SQL } from "bun";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  extractPgCode,
  extractPgConstraint,
  getClientIp,
  parseJsonBody,
  parseQuery,
  requireUuid,
  TS_ISO_FMT,
  TS_ISO_US_FMT,
  writeAuditLog,
} from "../http.ts";
import {
  assertSettlementCurrencyEnabled,
  createOrgWithWalletInTx,
  readEnterpriseOnboardingMode,
} from "../org-provisioning.ts";
import { createSessionMiddleware } from "../security.ts";

const MAX_PENDING_APPLICATIONS_PER_USER = 3;

const adminApplicationsQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    status: enterpriseApplicationStatusSchema.optional(),
    q: z.string().trim().max(120).optional(),
    before_created_at: z.iso.datetime({ offset: true }).optional(),
    before_id: z.uuid().optional(),
  })
  .strict()
  .refine((q) => (q.before_created_at === undefined) === (q.before_id === undefined), {
    message: "before_created_at and before_id must be provided together",
  });

type RawAppRow = EnterpriseApplicationView & {
  cursor_created_at?: string | undefined;
};

type RawOrgRow = Omit<OrganizationView, "tpm_limit" | "allowed_ip_cidrs"> & {
  allowed_ip_cidrs: string[] | null;
  enforce_ip_allowlist_on_console: boolean;
  rpm_limit: number | null;
  tpm_limit: string | null;
  is_internal: boolean;
};

const APP_SELECT = `
  a.id,
  a.applicant_user_id,
  u.email AS applicant_email,
  u.name AS applicant_name,
  a.company_name,
  a.slug,
  a.settlement_currency,
  a.legal_name,
  a.tax_id,
  a.billing_email,
  a.contact_name,
  a.contact_phone,
  a.expected_monthly_spend_note,
  a.status,
  a.reviewed_by_user_id,
  rv.email AS reviewed_by_email,
  to_char(a.reviewed_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS reviewed_at,
  a.review_note,
  a.created_organization_id,
  co.name AS created_organization_name,
  to_char(a.created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at,
  to_char(a.updated_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS updated_at
`;

function mapApplication(row: RawAppRow): EnterpriseApplicationView {
  return {
    id: row.id,
    applicant_user_id: row.applicant_user_id,
    ...(row.applicant_email !== undefined ? { applicant_email: row.applicant_email } : {}),
    ...(row.applicant_name !== undefined ? { applicant_name: row.applicant_name } : {}),
    company_name: row.company_name,
    slug: row.slug ?? null,
    settlement_currency: row.settlement_currency,
    legal_name: row.legal_name ?? "",
    tax_id: row.tax_id ?? null,
    billing_email: row.billing_email ?? null,
    contact_name: row.contact_name ?? null,
    contact_phone: row.contact_phone ?? null,
    expected_monthly_spend_note: row.expected_monthly_spend_note ?? null,
    status: row.status,
    reviewed_by_user_id: row.reviewed_by_user_id ?? null,
    ...(row.reviewed_by_email !== undefined
      ? { reviewed_by_email: row.reviewed_by_email ?? null }
      : {}),
    reviewed_at: row.reviewed_at ?? null,
    review_note: row.review_note ?? null,
    created_organization_id: row.created_organization_id ?? null,
    ...(row.created_organization_name !== undefined
      ? { created_organization_name: row.created_organization_name ?? null }
      : {}),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function mapOrganization(row: RawOrgRow): OrganizationView {
  return {
    ...row,
    allowed_ip_cidrs: Array.isArray(row.allowed_ip_cidrs) ? row.allowed_ip_cidrs : [],
    enforce_ip_allowlist_on_console: Boolean(row.enforce_ip_allowlist_on_console),
    rpm_limit: row.rpm_limit ?? null,
    tpm_limit: row.tpm_limit !== null ? Number(row.tpm_limit) : null,
    is_internal: Boolean(row.is_internal),
  };
}

async function fetchApplicationById(tx: SQL, id: string): Promise<EnterpriseApplicationView> {
  const [row] = await tx.unsafe<RawAppRow[]>(
    `SELECT ${APP_SELECT}
     FROM public.enterprise_applications a
     JOIN public.users u ON u.id = a.applicant_user_id
     LEFT JOIN public.users rv ON rv.id = a.reviewed_by_user_id
     LEFT JOIN public.organizations co ON co.id = a.created_organization_id
     WHERE a.id = $1::uuid`,
    [id],
  );
  if (!row)
    throw new GatewayError(404, "application_not_found", "Enterprise application not found");
  return mapApplication(row);
}

async function fetchOrgById(tx: SQL, id: string): Promise<OrganizationView> {
  const [row] = await tx<RawOrgRow[]>`
    SELECT
      id, name, slug, kind, settlement_currency, customer_group_id,
      referral_code, referred_by_org_id, min_balance_atoms::text, max_concurrency,
      allowed_ip_cidrs, enforce_ip_allowlist_on_console, rpm_limit, tpm_limit::text,
      is_internal, disabled,
      to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
    FROM public.organizations
    WHERE id = ${id}::uuid
  `;
  return mapOrganization(row!);
}

async function maybeUpsertBillingProfileInTx(
  tx: SQL,
  organizationId: string,
  profile: {
    readonly legalName: string;
    readonly taxId: string | null;
    readonly billingEmail: string | null;
  },
): Promise<void> {
  if (!profile.legalName && !profile.taxId && !profile.billingEmail) return;
  await tx`
    INSERT INTO public.org_billing_profiles (
      organization_id, legal_name, tax_id, billing_email, updated_at
    )
    VALUES (
      ${organizationId}::uuid,
      ${profile.legalName},
      ${profile.taxId},
      ${profile.billingEmail},
      now()
    )
    ON CONFLICT (organization_id) DO UPDATE SET
      legal_name = EXCLUDED.legal_name,
      tax_id = EXCLUDED.tax_id,
      billing_email = EXCLUDED.billing_email,
      updated_at = now()
  `;
}

function isPgUniqueViolation(error: unknown): { code: string; constraint: string } | null {
  const code = extractPgCode(error);
  if (code !== "23505") return null;
  return { code, constraint: extractPgConstraint(error) ?? "" };
}

export function registerClientEnterpriseApplicationRoutes(
  app: Hono<ConsoleEnv>,
  deps: ConsoleDeps,
): void {
  const requireClient = createSessionMiddleware(deps.db, deps.config, "client");

  app.get("/api/v1/enterprise-applications", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const [mode, rows] = await Promise.all([
      readEnterpriseOnboardingMode(deps.db),
      deps.db.unsafe<RawAppRow[]>(
        `SELECT ${APP_SELECT}
         FROM public.enterprise_applications a
         JOIN public.users u ON u.id = a.applicant_user_id
         LEFT JOIN public.users rv ON rv.id = a.reviewed_by_user_id
         LEFT JOIN public.organizations co ON co.id = a.created_organization_id
         WHERE a.applicant_user_id = $1::uuid
         ORDER BY a.created_at DESC, a.id DESC
         LIMIT 50`,
        [auth.user.id],
      ),
    ]);
    return c.json({
      enterprise_onboarding_mode: mode,
      items: rows.map(mapApplication),
    });
  });

  app.post("/api/v1/enterprise-applications", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, createEnterpriseApplicationInputSchema);
    const mode = await readEnterpriseOnboardingMode(deps.db);
    if (mode === "ADMIN_ONLY") {
      throw new GatewayError(
        403,
        "enterprise_self_service_disabled",
        "Enterprise onboarding is currently managed directly by platform administrators",
      );
    }

    const ip = getClientIp(c);
    const legalName = (input.legal_name ?? "").trim();
    const taxId = input.tax_id?.trim() ? input.tax_id.trim() : null;
    const billingEmail = input.billing_email ?? null;
    const contactName = input.contact_name?.trim() ? input.contact_name.trim() : null;
    const contactPhone = input.contact_phone?.trim() ? input.contact_phone.trim() : null;
    const spendNote = input.expected_monthly_spend_note?.trim()
      ? input.expected_monthly_spend_note.trim()
      : null;

    let outcome: {
      readonly application: EnterpriseApplicationView;
      readonly organization: OrganizationView | null;
    };
    try {
      outcome = await deps.db.begin("isolation level read committed", async (tx) => {
        const currency = await assertSettlementCurrencyEnabled(tx, input.settlement_currency);
        const appId = fastUuidV7();

        if (mode === "AUTO") {
          const createdOrg = await createOrgWithWalletInTx(tx, {
            ownerUserId: auth.user.id,
            name: input.company_name,
            slug: input.slug,
            kind: "TEAM",
            settlementCurrency: currency,
            isInternal: false,
          });
          await maybeUpsertBillingProfileInTx(tx, createdOrg.id, {
            legalName,
            taxId,
            billingEmail,
          });
          await tx`
            INSERT INTO public.enterprise_applications (
              id, applicant_user_id, company_name, slug, settlement_currency,
              legal_name, tax_id, billing_email, contact_name, contact_phone,
              expected_monthly_spend_note, status, reviewed_by_user_id, reviewed_at,
              review_note, created_organization_id
            )
            VALUES (
              ${appId}::uuid,
              ${auth.user.id}::uuid,
              ${input.company_name},
              ${createdOrg.slug},
              ${currency},
              ${legalName},
              ${taxId},
              ${billingEmail},
              ${contactName},
              ${contactPhone},
              ${spendNote},
              'APPROVED',
              NULL,
              now(),
              'auto_approved',
              ${createdOrg.id}::uuid
            )
          `;
          await writeAuditLog(tx, {
            actorUserId: auth.user.id,
            organizationId: createdOrg.id,
            action: "enterprise_application.auto_approve",
            targetType: "enterprise_application",
            targetId: appId,
            payload: {
              company_name: input.company_name,
              settlement_currency: currency,
              created_organization_id: createdOrg.id,
            },
            ip,
          });
          const [application, organization] = await Promise.all([
            fetchApplicationById(tx, appId),
            fetchOrgById(tx, createdOrg.id),
          ]);
          return { application, organization };
        }

        await tx`SELECT id FROM public.users WHERE id = ${auth.user.id}::uuid FOR UPDATE`;
        const pendingRows = await tx<{ id: string; company_name: string }[]>`
          SELECT id, company_name
          FROM public.enterprise_applications
          WHERE applicant_user_id = ${auth.user.id}::uuid
            AND status = 'PENDING'
        `;
        const normalizedTarget = input.company_name.trim().toLowerCase();
        if (pendingRows.some((r) => r.company_name.trim().toLowerCase() === normalizedTarget)) {
          throw new GatewayError(
            409,
            "duplicate_pending_application",
            "A pending enterprise application with this company name already exists",
          );
        }
        if (pendingRows.length >= MAX_PENDING_APPLICATIONS_PER_USER) {
          throw new GatewayError(
            429,
            "too_many_pending_applications",
            `You can have at most ${MAX_PENDING_APPLICATIONS_PER_USER} pending enterprise applications at once`,
          );
        }

        await tx`
          INSERT INTO public.enterprise_applications (
            id, applicant_user_id, company_name, slug, settlement_currency,
            legal_name, tax_id, billing_email, contact_name, contact_phone,
            expected_monthly_spend_note, status
          )
          VALUES (
            ${appId}::uuid,
            ${auth.user.id}::uuid,
            ${input.company_name},
            ${input.slug ?? null},
            ${currency},
            ${legalName},
            ${taxId},
            ${billingEmail},
            ${contactName},
            ${contactPhone},
            ${spendNote},
            'PENDING'
          )
        `;
        await writeAuditLog(tx, {
          actorUserId: auth.user.id,
          action: "enterprise_application.submit",
          targetType: "enterprise_application",
          targetId: appId,
          payload: {
            company_name: input.company_name,
            settlement_currency: currency,
          },
          ip,
        });
        return {
          application: await fetchApplicationById(tx, appId),
          organization: null,
        };
      });
    } catch (error) {
      const uniq = isPgUniqueViolation(error);
      if (uniq) {
        if (uniq.constraint.includes("pending_company")) {
          throw new GatewayError(
            409,
            "duplicate_pending_application",
            "A pending enterprise application with this company name already exists",
          );
        }
        if (uniq.constraint.includes("slug")) {
          throw new GatewayError(409, "slug_already_taken", "Organization slug is already taken");
        }
      }
      throw error;
    }

    if (outcome.organization) {
      await deps.invalidator.bumpConfigEpoch();
    }
    return c.json(outcome, 201);
  });

  app.post("/api/v1/enterprise-applications/:applicationId/cancel", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const applicationId = requireUuid(c.req.param("applicationId"), "applicationId");
    const ip = getClientIp(c);

    const application = await deps.db.begin("isolation level read committed", async (tx) => {
      const [existing] = await tx<{ id: string; applicant_user_id: string; status: string }[]>`
        SELECT id, applicant_user_id, status
        FROM public.enterprise_applications
        WHERE id = ${applicationId}::uuid
        FOR UPDATE
      `;
      if (!existing || existing.applicant_user_id !== auth.user.id) {
        throw new GatewayError(404, "application_not_found", "Enterprise application not found");
      }
      if (existing.status !== "PENDING") {
        throw new GatewayError(
          409,
          "application_already_processed",
          "Only pending enterprise applications can be cancelled",
        );
      }
      await tx`
        UPDATE public.enterprise_applications
        SET status = 'CANCELLED', updated_at = now()
        WHERE id = ${applicationId}::uuid
      `;
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "enterprise_application.cancel",
        targetType: "enterprise_application",
        targetId: applicationId,
        payload: {},
        ip,
      });
      return fetchApplicationById(tx, applicationId);
    });
    return c.json({ application });
  });
}

export function registerAdminEnterpriseApplicationRoutes(
  app: Hono<ConsoleEnv>,
  deps: ConsoleDeps,
): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/enterprise-applications", requireAdmin, async (c) => {
    const query = parseQuery(c, adminApplicationsQuerySchema);
    const searchPattern = query.q ? `%${query.q}%` : null;
    const statusFilter = query.status ?? null;
    const [rows, [countRow], [pendingRow]] = await Promise.all([
      deps.db.unsafe<RawAppRow[]>(
        `SELECT ${APP_SELECT},
           to_char(a.created_at AT TIME ZONE 'UTC', '${TS_ISO_US_FMT}') AS cursor_created_at
         FROM public.enterprise_applications a
         JOIN public.users u ON u.id = a.applicant_user_id
         LEFT JOIN public.users rv ON rv.id = a.reviewed_by_user_id
         LEFT JOIN public.organizations co ON co.id = a.created_organization_id
         WHERE ($1::text IS NULL OR a.status = $1::text)
           AND (
             $2::text IS NULL
             OR a.company_name ILIKE $2::text
             OR a.legal_name ILIKE $2::text
             OR u.email ILIKE $2::text
             OR u.name ILIKE $2::text
           )
           AND (
             $3::timestamptz IS NULL
             OR (a.created_at, a.id) < ($3::timestamptz, $4::uuid)
           )
         ORDER BY a.created_at DESC, a.id DESC
         LIMIT $5`,
        [
          statusFilter,
          searchPattern,
          query.before_created_at ?? null,
          query.before_id ?? null,
          query.limit + 1,
        ],
      ),
      deps.db<{ total: string }[]>`
        SELECT count(*)::text AS total
        FROM public.enterprise_applications a
        JOIN public.users u ON u.id = a.applicant_user_id
        WHERE (${statusFilter}::text IS NULL OR a.status = ${statusFilter}::text)
          AND (
            ${searchPattern}::text IS NULL
            OR a.company_name ILIKE ${searchPattern}::text
            OR a.legal_name ILIKE ${searchPattern}::text
            OR u.email ILIKE ${searchPattern}::text
            OR u.name ILIKE ${searchPattern}::text
          )
      `,
      deps.db<{ pending_count: string }[]>`
        SELECT count(*)::text AS pending_count
        FROM public.enterprise_applications
        WHERE status = 'PENDING'
      `,
    ]);
    const hasMore = rows.length > query.limit;
    const sliced = rows.slice(0, query.limit);
    const last = sliced.at(-1);
    return c.json({
      items: sliced.map(mapApplication),
      next_cursor:
        hasMore && last
          ? { before_created_at: last.cursor_created_at ?? last.created_at, before_id: last.id }
          : null,
      total: Number(countRow?.total ?? "0"),
      pending_count: Number(pendingRow?.pending_count ?? "0"),
    });
  });

  app.post("/admin/v1/enterprise-applications/:applicationId/approve", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const applicationId = requireUuid(c.req.param("applicationId"), "applicationId");
    const input = await parseJsonBody(c, approveEnterpriseApplicationInputSchema);
    const ip = getClientIp(c);

    let approved: {
      readonly application: EnterpriseApplicationView;
      readonly organization: OrganizationView;
      readonly grant: { grant_id: string | null; amount_atoms: string; currency: string } | null;
      readonly grantSyncSnapshot: HydratedOrgBalance | null;
    };
    try {
      approved = await deps.db.begin("isolation level read committed", async (tx) => {
        const [existing] = await tx<
          {
            id: string;
            applicant_user_id: string;
            company_name: string;
            slug: string | null;
            settlement_currency: string;
            legal_name: string;
            tax_id: string | null;
            billing_email: string | null;
            status: string;
          }[]
        >`
          SELECT
            id, applicant_user_id, company_name, slug, settlement_currency,
            legal_name, tax_id, billing_email, status
          FROM public.enterprise_applications
          WHERE id = ${applicationId}::uuid
          FOR UPDATE
        `;
        if (!existing) {
          throw new GatewayError(404, "application_not_found", "Enterprise application not found");
        }
        if (existing.status !== "PENDING") {
          throw new GatewayError(
            409,
            "application_already_processed",
            "Enterprise application has already been processed",
          );
        }

        const currency = await assertSettlementCurrencyEnabled(
          tx,
          input.settlement_currency ?? existing.settlement_currency,
        );
        const createdOrg = await createOrgWithWalletInTx(tx, {
          ownerUserId: existing.applicant_user_id,
          name: existing.company_name,
          slug: existing.slug ?? undefined,
          kind: "TEAM",
          settlementCurrency: currency,
          isInternal: false,
          customerGroupId: input.customer_group_id ?? null,
          minBalanceAtoms: input.min_balance_atoms,
          maxConcurrency: input.max_concurrency,
          rpmLimit: input.rpm_limit ?? null,
          tpmLimit: input.tpm_limit ?? null,
        });
        await maybeUpsertBillingProfileInTx(tx, createdOrg.id, {
          legalName: existing.legal_name,
          taxId: existing.tax_id,
          billingEmail: existing.billing_email,
        });
        let grant: { grant_id: string | null; amount_atoms: string; currency: string } | null =
          null;
        let grantSyncSnapshot: HydratedOrgBalance | null = null;
        if (input.initial_grant_atoms) {
          const granted = await grantCreditInTx(tx, {
            organizationId: createdOrg.id,
            source: "ADMIN_GRANT",
            amountAtoms: BigInt(input.initial_grant_atoms),
            expiresAt: input.grant_expires_at ?? null,
            idempotencyKey: `enterprise_app_grant:${applicationId}`,
            referenceType: "enterprise_application",
            referenceId: applicationId,
          });
          grant = {
            grant_id: granted.result.grantId,
            amount_atoms: input.initial_grant_atoms,
            currency,
          };
          grantSyncSnapshot = granted.syncSnapshot;
        }
        await tx`
          UPDATE public.enterprise_applications
          SET
            status = 'APPROVED',
            settlement_currency = ${currency},
            reviewed_by_user_id = ${auth.user.id}::uuid,
            reviewed_at = now(),
            review_note = ${input.review_note ?? null},
            created_organization_id = ${createdOrg.id}::uuid,
            updated_at = now()
          WHERE id = ${applicationId}::uuid
        `;
        await writeAuditLog(tx, {
          actorUserId: auth.user.id,
          organizationId: createdOrg.id,
          action: "enterprise_application.approve",
          targetType: "enterprise_application",
          targetId: applicationId,
          payload: {
            applicant_user_id: existing.applicant_user_id,
            company_name: existing.company_name,
            settlement_currency: currency,
            created_organization_id: createdOrg.id,
            customer_group_id: input.customer_group_id ?? null,
            initial_grant_atoms: input.initial_grant_atoms ?? null,
            review_note: input.review_note ?? null,
          },
          ip,
        });
        const [application, organization] = await Promise.all([
          fetchApplicationById(tx, applicationId),
          fetchOrgById(tx, createdOrg.id),
        ]);
        return { application, organization, grant, grantSyncSnapshot };
      });
    } catch (error) {
      const uniq = isPgUniqueViolation(error);
      if (uniq && uniq.constraint.includes("slug")) {
        throw new GatewayError(409, "slug_already_taken", "Organization slug is already taken");
      }
      throw error;
    }

    if (approved.grantSyncSnapshot) {
      await deps.quotaGuard.syncBalance(approved.grantSyncSnapshot);
    }
    await deps.invalidator.bumpConfigEpoch();
    return c.json({
      application: approved.application,
      organization: approved.organization,
      grant: approved.grant,
    });
  });

  app.post("/admin/v1/enterprise-applications/:applicationId/reject", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const applicationId = requireUuid(c.req.param("applicationId"), "applicationId");
    const input = await parseJsonBody(c, rejectEnterpriseApplicationInputSchema);
    const ip = getClientIp(c);

    const application = await deps.db.begin("isolation level read committed", async (tx) => {
      const [existing] = await tx<{ id: string; applicant_user_id: string; status: string }[]>`
        SELECT id, applicant_user_id, status
        FROM public.enterprise_applications
        WHERE id = ${applicationId}::uuid
        FOR UPDATE
      `;
      if (!existing) {
        throw new GatewayError(404, "application_not_found", "Enterprise application not found");
      }
      if (existing.status !== "PENDING") {
        throw new GatewayError(
          409,
          "application_already_processed",
          "Enterprise application has already been processed",
        );
      }
      await tx`
        UPDATE public.enterprise_applications
        SET
          status = 'REJECTED',
          reviewed_by_user_id = ${auth.user.id}::uuid,
          reviewed_at = now(),
          review_note = ${input.review_note},
          updated_at = now()
        WHERE id = ${applicationId}::uuid
      `;
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "enterprise_application.reject",
        targetType: "enterprise_application",
        targetId: applicationId,
        payload: {
          applicant_user_id: existing.applicant_user_id,
          review_note: input.review_note,
        },
        ip,
      });
      return fetchApplicationById(tx, applicationId);
    });
    return c.json({ application });
  });
}
