import type { SettlementCurrency } from "@gateway/kernel";
import { sql } from "drizzle-orm";
import { check, index, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { type EnterpriseApplicationStatus, pgTimestamptz } from "./columns.ts";
import { currencies } from "./currencies.ts";
import { organizations, users } from "./identity.ts";

export const enterpriseApplications = pgTable(
  "enterprise_applications",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    applicantUserId: uuid("applicant_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    companyName: text("company_name").notNull(),
    slug: text("slug"),
    settlementCurrency: text("settlement_currency")
      .$type<SettlementCurrency>()
      .notNull()
      .references(() => currencies.code, { onDelete: "restrict" }),
    legalName: text("legal_name").notNull().default(""),
    taxId: text("tax_id"),
    billingEmail: text("billing_email"),
    contactName: text("contact_name"),
    contactPhone: text("contact_phone"),
    expectedMonthlySpendNote: text("expected_monthly_spend_note"),
    status: text("status").$type<EnterpriseApplicationStatus>().notNull().default("PENDING"),
    reviewedByUserId: uuid("reviewed_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    reviewedAt: pgTimestamptz("reviewed_at"),
    reviewNote: text("review_note"),
    createdOrganizationId: uuid("created_organization_id").references(() => organizations.id, {
      onDelete: "set null",
    }),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
    updatedAt: pgTimestamptz("updated_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    uniqueIndex("enterprise_applications_pending_company_uidx")
      .on(t.applicantUserId, sql`lower(btrim(${t.companyName}))`)
      .where(sql`${t.status} = 'PENDING'`),
    index("enterprise_applications_status_created_idx").on(t.status, t.createdAt, t.id),
    index("enterprise_applications_applicant_created_idx").on(t.applicantUserId, t.createdAt, t.id),
    check(
      "enterprise_applications_company_name_check",
      sql`char_length(btrim(${t.companyName})) BETWEEN 1 AND 120`,
    ),
    check(
      "enterprise_applications_status_check",
      sql`${t.status} IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')`,
    ),
    check(
      "enterprise_applications_review_consistency_check",
      sql`(${t.status} IN ('PENDING', 'CANCELLED') AND ${t.reviewedAt} IS NULL AND ${t.createdOrganizationId} IS NULL) OR (${t.status} = 'APPROVED' AND ${t.reviewedAt} IS NOT NULL) OR (${t.status} = 'REJECTED' AND ${t.reviewedAt} IS NOT NULL AND ${t.createdOrganizationId} IS NULL)`,
    ),
  ],
);
