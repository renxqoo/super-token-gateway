import { operations } from "@gateway/ai/values";
import { z } from "zod";
import { normalizedEmailSchema } from "./auth.ts";
import { atomsSchema, currencySchema, positiveAtomsSchema } from "./billing.ts";

export const discoveredUpstreamModelSchema = z
  .object({
    upstream_model_id: z.string().min(1).max(200),
    suggested_public_id: z.string().min(1).max(150),
    display_name: z.string().min(1).max(150),
    provider_family: z.string().min(1).max(64),
    context_window: z.number().int().min(1).max(100_000_000),
    max_output_tokens: z.number().int().min(1).max(10_000_000),
    capabilities: z.array(z.string().min(1).max(64)).max(32),
    already_exists: z.boolean(),
  })
  .strict();

export const modelOnboardingPreviewInputSchema = z
  .object({
    channel_id: z.uuid(),
    upstream_model_ids: z.array(z.string().trim().min(1).max(200)).max(500).optional(),
  })
  .strict();

export const modelOnboardingPreviewResponseSchema = z
  .object({
    channel_id: z.uuid(),
    existing: z.number().int().min(0),
    to_create: z.number().int().min(0),
    items: z.array(discoveredUpstreamModelSchema),
  })
  .strict();

export const modelOnboardingApplyItemSchema = z
  .object({
    upstream_model_id: z.string().trim().min(1).max(200),
    public_id: z.string().trim().min(1).max(150),
    display_name: z.string().trim().min(1).max(150),
    provider_family: z.string().trim().min(1).max(64),
    capabilities: z.array(z.string().trim().min(1).max(64)).max(32).default([]),
    allowed_operations: z.array(z.enum(operations)).max(32).default([]),
    context_window: z.number().int().min(1).max(100_000_000).default(128_000),
    max_output_tokens: z.number().int().min(1).max(10_000_000).default(8_192),
    priority: z.number().int().min(0).max(100_000).default(100),
    weight: z.number().int().min(0).max(100_000).default(100),
  })
  .strict();

export const modelOnboardingApplyInputSchema = z
  .object({
    channel_id: z.uuid(),
    items: z.array(modelOnboardingApplyItemSchema).min(1).max(500),
  })
  .strict();

export const modelOnboardingApplyResponseSchema = z
  .object({
    created_models: z.number().int().min(0),
    created_routes: z.number().int().min(0),
    skipped_existing: z.number().int().min(0),
  })
  .strict();

export const orgProviderSortSchema = z.enum(["default", "price", "latency", "throughput"]);

export const upsertOrgRoutingPreferencesInputSchema = z
  .object({
    default_provider_sort: orgProviderSortSchema.default("default"),
    allowed_providers: z.array(z.string().trim().min(1).max(120)).max(64).default([]),
    ignored_providers: z.array(z.string().trim().min(1).max(120)).max(64).default([]),
    fallback_models: z.array(z.string().trim().min(1).max(150)).max(16).default([]),
    zdr_only: z.boolean().default(false),
    playground_presets: z.record(z.string().min(1).max(64), z.unknown()).default({}),
  })
  .strict();

export const orgRoutingPreferencesViewSchema = upsertOrgRoutingPreferencesInputSchema.extend({
  organization_id: z.uuid(),
  updated_at: z.iso.datetime({ offset: true }),
});

export type OrgRoutingPreferencesView = z.infer<typeof orgRoutingPreferencesViewSchema>;

export const upsertOrgBillingProfileInputSchema = z
  .object({
    legal_name: z.string().trim().min(1).max(200),
    tax_id: z.string().trim().min(1).max(64).nullable().optional(),
    billing_email: normalizedEmailSchema.nullable().optional(),
    address_line1: z.string().trim().min(1).max(300).nullable().optional(),
    city: z.string().trim().min(1).max(120).nullable().optional(),
    country: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .nullable()
      .optional(),
  })
  .strict();

export const orgBillingProfileViewSchema = z
  .object({
    organization_id: z.uuid(),
    legal_name: z.string().max(200),
    tax_id: z.string().max(64).nullable(),
    billing_email: z.string().max(254).nullable(),
    address_line1: z.string().max(300).nullable(),
    city: z.string().max(120).nullable(),
    country: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .nullable(),
    updated_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type OrgBillingProfileView = z.infer<typeof orgBillingProfileViewSchema>;

export const createMemberAllocationInputSchema = z
  .object({
    user_id: z.uuid(),
    allocated_atoms: positiveAtomsSchema,
    expires_at: z.iso.datetime({ offset: true }).nullable().optional(),
    reason: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

export const updateMemberAllocationInputSchema = z
  .object({
    allocated_atoms: positiveAtomsSchema.optional(),
    expires_at: z.iso.datetime({ offset: true }).nullable().optional(),
    reason: z.string().trim().max(500).nullable().optional(),
  })
  .strict()
  .refine((input) => Object.keys(input).length > 0, {
    message: "At least one allocation field must be provided",
  });

export const batchMemberAllocationsInputSchema = z
  .object({
    items: z.array(createMemberAllocationInputSchema).min(1).max(200),
  })
  .strict();

export const memberAllocationViewSchema = z
  .object({
    id: z.uuid(),
    organization_id: z.uuid(),
    user_id: z.uuid(),
    currency: currencySchema,
    allocated_atoms: positiveAtomsSchema,
    spent_atoms: atomsSchema,
    remaining_atoms: atomsSchema,
    expires_at: z.iso.datetime({ offset: true }).nullable(),
    revoked_at: z.iso.datetime({ offset: true }).nullable(),
    revoked_by_user_id: z.uuid().nullable(),
    reason: z.string().nullable(),
    allocation_version: atomsSchema,
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type MemberAllocationView = z.infer<typeof memberAllocationViewSchema>;
