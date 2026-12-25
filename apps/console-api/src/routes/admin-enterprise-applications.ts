import { grantCreditInTx, type HydratedOrgBalance } from "@gateway/billing";
import {
  approveEnterpriseApplicationInputSchema,
  enterpriseApplicationStatusSchema,
  GatewayError,
  rejectEnterpriseApplicationInputSchema,
  type EnterpriseApplicationView,
  type OrganizationView,
} from "@gateway/contracts";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  getClientIp,
  parseJsonBody,
  parseQuery,
  requireUuid,
  sliceCursorPage,
  TS_ISO_US_FMT,
  writeAuditLog,
} from "../http.ts";
import {
  ENTERPRISE_APP_SELECT,
  fetchEnterpriseCreatedOrgById,
  findEnterpriseApplicationById,
  isPgUniqueViolation,
  mapEnterpriseApplicationRow,
  maybeUpsertBillingProfileInTx,
  type RawEnterpriseAppRow,
} from "../lib/enterprise-application-queries.ts";
import { assertSettlementCurrencyEnabled, createOrgWithWalletInTx } from "../org-provisioning.ts";
import { createSessionMiddleware } from "../security.ts";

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
      deps.db.unsafe<RawEnterpriseAppRow[]>(
        `SELECT ${ENTERPRISE_APP_SELECT},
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
    const page = sliceCursorPage(
      rows,
      query.limit,
      (last) => ({
        before_created_at: last.cursor_created_at ?? last.created_at,
        before_id: last.id,
      }),
      mapEnterpriseApplicationRow,
    );
    return c.json({
      items: page.items,
      next_cursor: page.nextCursor,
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

        const [applicant] = await tx<{ id: string; disabled: boolean }[]>`
          SELECT id, disabled
          FROM public.users
          WHERE id = ${existing.applicant_user_id}::uuid
          FOR SHARE
        `;
        if (applicant?.disabled) {
          throw new GatewayError(
            409,
            "user_disabled",
            "Cannot approve enterprise application for a disabled user",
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
          findEnterpriseApplicationById(tx, applicationId),
          fetchEnterpriseCreatedOrgById(tx, createdOrg.id),
        ]);
        if (!application) {
          throw new GatewayError(404, "application_not_found", "Enterprise application not found");
        }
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
      const updated = await findEnterpriseApplicationById(tx, applicationId);
      if (!updated) {
        throw new GatewayError(404, "application_not_found", "Enterprise application not found");
      }
      return updated;
    });
    return c.json({ application });
  });
}
