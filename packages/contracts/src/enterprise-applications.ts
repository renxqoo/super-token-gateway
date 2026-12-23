import { z } from "zod";
import { normalizedEmailSchema } from "./auth.ts";
import {
  atomsSchema,
  positiveAtomsSchema,
  settlementCurrencySchema,
  signedAtomsSchema,
} from "./billing.ts";
import { organizationSlugSchema } from "./organizations.ts";
import { orgOptionalRpmLimitSchema, orgOptionalTpmLimitSchema } from "./risk-control.ts";

export const enterpriseOnboardingModeSchema = z.enum(["APPROVAL", "AUTO", "ADMIN_ONLY"]);
export type EnterpriseOnboardingModeContract = z.infer<typeof enterpriseOnboardingModeSchema>;

export const enterpriseApplicationStatusSchema = z.enum([
  "PENDING",
  "APPROVED",
  "REJECTED",
  "CANCELLED",
]);
export type EnterpriseApplicationStatusContract = z.infer<typeof enterpriseApplicationStatusSchema>;

export const createEnterpriseApplicationInputSchema = z
  .object({
    company_name: z.string().trim().min(1).max(120),
    slug: organizationSlugSchema.optional(),
    settlement_currency: settlementCurrencySchema,
    legal_name: z.string().trim().max(200).optional(),
    tax_id: z.string().trim().max(64).nullable().optional(),
    billing_email: normalizedEmailSchema.nullable().optional(),
    contact_name: z.string().trim().max(120).nullable().optional(),
    contact_phone: z.string().trim().max(40).nullable().optional(),
    expected_monthly_spend_note: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

export type CreateEnterpriseApplicationInput = z.infer<
  typeof createEnterpriseApplicationInputSchema
>;

export const approveEnterpriseApplicationInputSchema = z
  .object({
    settlement_currency: settlementCurrencySchema.optional(),
    customer_group_id: z.string().trim().min(1).max(64).nullable().optional(),
    min_balance_atoms: signedAtomsSchema.optional(),
    max_concurrency: z.number().int().min(1).max(100_000).optional(),
    rpm_limit: orgOptionalRpmLimitSchema.optional(),
    tpm_limit: orgOptionalTpmLimitSchema.optional(),
    initial_grant_atoms: positiveAtomsSchema.optional(),
    grant_expires_at: z.iso.datetime({ offset: true }).nullable().optional(),
    review_note: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

export type ApproveEnterpriseApplicationInput = z.infer<
  typeof approveEnterpriseApplicationInputSchema
>;

export const rejectEnterpriseApplicationInputSchema = z
  .object({
    review_note: z.string().trim().min(1).max(500),
  })
  .strict();

export type RejectEnterpriseApplicationInput = z.infer<
  typeof rejectEnterpriseApplicationInputSchema
>;

export const enterpriseApplicationViewSchema = z
  .object({
    id: z.uuid(),
    applicant_user_id: z.uuid(),
    applicant_email: normalizedEmailSchema.optional(),
    applicant_name: z.string().max(120).optional(),
    company_name: z.string().min(1).max(120),
    slug: z.string().max(64).nullable(),
    settlement_currency: settlementCurrencySchema,
    legal_name: z.string().max(200),
    tax_id: z.string().max(64).nullable(),
    billing_email: z.string().max(254).nullable(),
    contact_name: z.string().max(120).nullable(),
    contact_phone: z.string().max(40).nullable(),
    expected_monthly_spend_note: z.string().max(500).nullable(),
    status: enterpriseApplicationStatusSchema,
    reviewed_by_user_id: z.uuid().nullable(),
    reviewed_by_email: normalizedEmailSchema.nullable().optional(),
    reviewed_at: z.iso.datetime({ offset: true }).nullable(),
    review_note: z.string().max(500).nullable(),
    created_organization_id: z.uuid().nullable(),
    created_organization_name: z.string().max(120).nullable().optional(),
    created_at: z.iso.datetime({ offset: true }),
    updated_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type EnterpriseApplicationView = z.infer<typeof enterpriseApplicationViewSchema>;

export const createPlatformAdminInputSchema = z
  .object({
    email: normalizedEmailSchema,
    password: z.string().min(8).max(128),
    name: z.string().trim().min(1).max(120),
  })
  .strict();

export type CreatePlatformAdminInput = z.infer<typeof createPlatformAdminInputSchema>;

export const memberAllocationSummarySchema = z
  .object({
    id: z.uuid(),
    currency: settlementCurrencySchema,
    allocated_atoms: atomsSchema,
    spent_atoms: atomsSchema,
    remaining_atoms: atomsSchema,
    expires_at: z.iso.datetime({ offset: true }).nullable(),
  })
  .strict();

export type MemberAllocationSummaryView = z.infer<typeof memberAllocationSummarySchema>;
