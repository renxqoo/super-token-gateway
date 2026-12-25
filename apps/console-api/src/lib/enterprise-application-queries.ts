import type { EnterpriseApplicationView, OrganizationView } from "@gateway/contracts";
import type { SQL } from "bun";
import { extractPgCode, extractPgConstraint, TS_ISO_FMT } from "../http.ts";
import { mapOrgRow, orgSelectColumns, type RawOrgRow } from "./org-queries.ts";

export type RawEnterpriseAppRow = EnterpriseApplicationView & {
  cursor_created_at?: string | undefined;
};

export const ENTERPRISE_APP_SELECT = `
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

export function mapEnterpriseApplicationRow(row: RawEnterpriseAppRow): EnterpriseApplicationView {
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

export async function findEnterpriseApplicationById(
  tx: SQL,
  id: string,
): Promise<EnterpriseApplicationView | null> {
  const [row] = await tx.unsafe<RawEnterpriseAppRow[]>(
    `SELECT ${ENTERPRISE_APP_SELECT}
     FROM public.enterprise_applications a
     JOIN public.users u ON u.id = a.applicant_user_id
     LEFT JOIN public.users rv ON rv.id = a.reviewed_by_user_id
     LEFT JOIN public.organizations co ON co.id = a.created_organization_id
     WHERE a.id = $1::uuid`,
    [id],
  );
  return row ? mapEnterpriseApplicationRow(row) : null;
}

export async function fetchEnterpriseCreatedOrgById(
  tx: SQL,
  id: string,
): Promise<OrganizationView> {
  const [row] = await tx.unsafe<RawOrgRow[]>(
    `SELECT ${orgSelectColumns("o")}
     FROM public.organizations o
     WHERE o.id = $1::uuid`,
    [id],
  );
  return mapOrgRow(row!);
}

export async function maybeUpsertBillingProfileInTx(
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

export function isPgUniqueViolation(error: unknown): { code: string; constraint: string } | null {
  const code = extractPgCode(error);
  if (code !== "23505") return null;
  return { code, constraint: extractPgConstraint(error) ?? "" };
}
