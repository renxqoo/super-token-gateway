import {
  createEnterpriseApplicationInputSchema,
  GatewayError,
  type EnterpriseApplicationView,
  type OrganizationView,
} from "@gateway/contracts";
import { fastUuidV7 } from "@gateway/db";
import type { Hono } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import { getClientIp, parseJsonBody, requireUuid, writeAuditLog } from "../http.ts";
import {
  ENTERPRISE_APP_SELECT,
  fetchEnterpriseCreatedOrgById,
  findEnterpriseApplicationById,
  isPgUniqueViolation,
  mapEnterpriseApplicationRow,
  maybeUpsertBillingProfileInTx,
  type RawEnterpriseAppRow,
} from "../lib/enterprise-application-queries.ts";
import {
  assertSettlementCurrencyEnabled,
  createOrgWithWalletInTx,
  readEnterpriseOnboardingMode,
} from "../org-provisioning.ts";
import { createSessionMiddleware } from "../security.ts";

const MAX_PENDING_APPLICATIONS_PER_USER = 3;

export function registerClientEnterpriseApplicationRoutes(
  app: Hono<ConsoleEnv>,
  deps: ConsoleDeps,
): void {
  const requireClient = createSessionMiddleware(deps.db, deps.config, "client");

  app.get("/api/v1/enterprise-applications", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const [mode, rows] = await Promise.all([
      readEnterpriseOnboardingMode(deps.db),
      deps.db.unsafe<RawEnterpriseAppRow[]>(
        `SELECT ${ENTERPRISE_APP_SELECT}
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
      items: rows.map(mapEnterpriseApplicationRow),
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
            findEnterpriseApplicationById(tx, appId),
            fetchEnterpriseCreatedOrgById(tx, createdOrg.id),
          ]);
          if (!application) {
            throw new GatewayError(
              404,
              "application_not_found",
              "Enterprise application not found",
            );
          }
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
        const application = await findEnterpriseApplicationById(tx, appId);
        if (!application) {
          throw new GatewayError(404, "application_not_found", "Enterprise application not found");
        }
        return { application, organization: null };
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
      const updated = await findEnterpriseApplicationById(tx, applicationId);
      if (!updated) {
        throw new GatewayError(404, "application_not_found", "Enterprise application not found");
      }
      return updated;
    });
    return c.json({ application });
  });
}
