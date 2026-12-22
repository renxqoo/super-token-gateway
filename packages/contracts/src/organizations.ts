import { z } from "zod";
import { normalizedEmailSchema } from "./auth.ts";
import { atomsSchema, settlementCurrencySchema, signedAtomsSchema } from "./billing.ts";

export const organizationKindSchema = z.enum(["PERSONAL", "TEAM"]);
export const orgMemberRoleSchema = z.enum(["OWNER", "ADMIN", "MEMBER"]);
export const apiKeySpendWindowSchema = z.enum(["DAILY", "MONTHLY", "LIFETIME"]);

export const organizationSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])?$/);

export const createOrganizationInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    slug: organizationSlugSchema.optional(),
    kind: organizationKindSchema.default("TEAM"),
    settlement_currency: settlementCurrencySchema,
    referral_code: z.string().trim().min(1).max(64).optional(),
  })
  .strict();

export type CreateOrganizationInput = z.infer<typeof createOrganizationInputSchema>;

export const updateOrganizationInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    settlement_currency: settlementCurrencySchema.optional(),
    customer_group_id: z.string().trim().min(1).max(64).nullable().optional(),
    min_balance_atoms: signedAtomsSchema.optional(),
    max_concurrency: z.number().int().min(1).max(100_000).optional(),
    disabled: z.boolean().optional(),
  })
  .strict();

export type UpdateOrganizationInput = z.infer<typeof updateOrganizationInputSchema>;

export const adminCreateOrganizationInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    slug: organizationSlugSchema.optional(),
    settlement_currency: settlementCurrencySchema,
    owner_user_id: z.uuid().optional(),
    owner_email: normalizedEmailSchema.optional(),
    customer_group_id: z.string().trim().min(1).max(64).nullable().optional(),
    min_balance_atoms: signedAtomsSchema.optional(),
    max_concurrency: z.number().int().min(1).max(100_000).optional(),
  })
  .strict()
  .refine((v) => v.owner_user_id !== undefined || v.owner_email !== undefined, {
    message: "Either owner_user_id or owner_email is required",
  });

export type AdminCreateOrganizationInput = z.infer<typeof adminCreateOrganizationInputSchema>;

export const organizationSchema = z
  .object({
    id: z.uuid(),
    name: z.string().min(1).max(120),
    slug: organizationSlugSchema,
    kind: organizationKindSchema,
    settlement_currency: settlementCurrencySchema,
    customer_group_id: z.string().max(64).nullable().optional(),
    referral_code: z.string().min(1).max(64),
    referred_by_org_id: z.uuid().nullable(),
    referred_by_org_name: z.string().max(120).nullable().optional(),
    referred_by_org_slug: z.string().max(64).nullable().optional(),
    min_balance_atoms: signedAtomsSchema,
    max_concurrency: z.number().int().min(1),
    disabled: z.boolean(),
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type OrganizationView = z.infer<typeof organizationSchema>;

export const orgMemberSchema = z
  .object({
    organization_id: z.uuid(),
    user_id: z.uuid(),
    role: orgMemberRoleSchema,
    suspended: z.boolean().optional(),
    email: normalizedEmailSchema.optional(),
    name: z.string().max(120).optional(),
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type OrgMemberView = z.infer<typeof orgMemberSchema>;

export const updateOrgMemberRoleInputSchema = z
  .object({
    role: orgMemberRoleSchema.optional(),
    suspended: z.boolean().optional(),
  })
  .strict()
  .refine((v) => v.role !== undefined || v.suspended !== undefined, {
    message: "At least one of role or suspended must be provided",
  });

export const updateOrgMemberInputSchema = updateOrgMemberRoleInputSchema;
export type UpdateOrgMemberInput = z.infer<typeof updateOrgMemberInputSchema>;

export const createOrgInvitationInputSchema = z
  .object({
    email: normalizedEmailSchema,
    role: orgMemberRoleSchema.default("MEMBER"),
  })
  .strict();

export type CreateOrgInvitationInput = z.infer<typeof createOrgInvitationInputSchema>;

export const batchOrgInvitationsInputSchema = z
  .object({
    items: z.array(createOrgInvitationInputSchema).min(1).max(50),
  })
  .strict();

export type BatchOrgInvitationsInput = z.infer<typeof batchOrgInvitationsInputSchema>;

export const acceptOrgInvitationInputSchema = z
  .object({
    token: z.string().min(16).max(256),
  })
  .strict();

export const orgInvitationSchema = z
  .object({
    id: z.uuid(),
    organization_id: z.uuid(),
    invited_by_user_id: z.uuid(),
    email: normalizedEmailSchema,
    role: orgMemberRoleSchema,
    expires_at: z.iso.datetime({ offset: true }),
    accepted_at: z.iso.datetime({ offset: true }).nullable(),
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type OrgInvitationView = z.infer<typeof orgInvitationSchema>;

const allowedModelsSchema = z
  .array(z.string().trim().min(1).max(150))
  .max(200)
  .refine((models) => new Set(models).size === models.length, "allowed_models must be distinct");

const apiKeyTagsSchema = z.array(z.string().trim().min(1).max(64)).max(32);

export const createApiKeyInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    member_user_id: z.uuid().nullable().optional(),
    allowed_models: allowedModelsSchema.nullable().optional(),
    tags: apiKeyTagsSchema.optional(),
    rpm_limit: z.number().int().min(1).max(1_000_000).nullable().optional(),
    tpm_limit: z.number().int().min(1).max(9_007_199_254_740_991).nullable().optional(),
    max_concurrency: z.number().int().min(1).max(100_000).nullable().optional(),
    spend_limit_atoms: atomsSchema.nullable().optional(),
    spend_limit_window: apiKeySpendWindowSchema.nullable().optional(),
    expires_at: z.iso.datetime({ offset: true }).nullable().optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (
      input.spend_limit_atoms !== undefined &&
      input.spend_limit_atoms !== null &&
      !input.spend_limit_window
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["spend_limit_window"],
        message: "spend_limit_window is required when spend_limit_atoms is set",
      });
    }
  });

export type CreateApiKeyInput = z.infer<typeof createApiKeyInputSchema>;

export const updateApiKeyInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    member_user_id: z.uuid().nullable().optional(),
    allowed_models: allowedModelsSchema.nullable().optional(),
    tags: apiKeyTagsSchema.optional(),
    rpm_limit: z.number().int().min(1).max(1_000_000).nullable().optional(),
    tpm_limit: z.number().int().min(1).max(9_007_199_254_740_991).nullable().optional(),
    max_concurrency: z.number().int().min(1).max(100_000).nullable().optional(),
    spend_limit_atoms: atomsSchema.nullable().optional(),
    spend_limit_window: apiKeySpendWindowSchema.nullable().optional(),
    enabled: z.boolean().optional(),
    expires_at: z.iso.datetime({ offset: true }).nullable().optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (
      input.spend_limit_atoms !== undefined &&
      input.spend_limit_atoms !== null &&
      input.spend_limit_window === null
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["spend_limit_window"],
        message: "spend_limit_window cannot be cleared while spend_limit_atoms is set",
      });
    }
  });

export type UpdateApiKeyInput = z.infer<typeof updateApiKeyInputSchema>;

export const apiKeySchema = z
  .object({
    id: z.uuid(),
    organization_id: z.uuid(),
    organization_currency: settlementCurrencySchema.nullable().optional(),
    created_by_user_id: z.uuid().nullable(),
    member_user_id: z.uuid().nullable(),
    name: z.string().min(1).max(120),
    key_prefix: z.string().min(1).max(32),
    allowed_models: z.array(z.string()).nullable(),
    tags: z.array(z.string().max(64)),
    rpm_limit: z.number().int().min(1).nullable(),
    tpm_limit: z.number().int().min(1).nullable(),
    max_concurrency: z.number().int().min(1).nullable(),
    spend_limit_atoms: atomsSchema.nullable(),
    spend_limit_window: apiKeySpendWindowSchema.nullable(),
    current_spend_atoms: atomsSchema.optional(),
    current_spend_window_key: z.string().nullable().optional(),
    enabled: z.boolean(),
    revoked_at: z.iso.datetime({ offset: true }).nullable().optional(),
    expires_at: z.iso.datetime({ offset: true }).nullable(),
    last_used_at: z.iso.datetime({ offset: true }).nullable(),
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type ApiKeyView = z.infer<typeof apiKeySchema>;

export const createApiKeyResponseSchema = z
  .object({
    api_key: apiKeySchema,
    secret_key: z.string().min(1),
  })
  .strict();

export type CreateApiKeyResponse = z.infer<typeof createApiKeyResponseSchema>;
