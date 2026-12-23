import { z } from "zod";

export const ipCidrStringSchema = z.string().trim().min(1).max(64);
export const ipCidrListSchema = z.array(ipCidrStringSchema).max(128);

export const rateLimitOverrideScopeSchema = z.enum(["ORG", "API_KEY"]);
export type RateLimitOverrideScopeContract = z.infer<typeof rateLimitOverrideScopeSchema>;

export const orgOptionalRpmLimitSchema = z.number().int().min(0).max(1_000_000).nullable();
export const orgOptionalTpmLimitSchema = z
  .number()
  .int()
  .min(0)
  .max(9_007_199_254_740_991)
  .nullable();
export const modelDefaultRpmLimitSchema = z.number().int().min(1).max(1_000_000).nullable();
export const modelDefaultTpmLimitSchema = z
  .number()
  .int()
  .min(1)
  .max(9_007_199_254_740_991)
  .nullable();
export const modelDefaultMaxConcurrencySchema = z.number().int().min(1).max(100_000).nullable();

export const upsertRateLimitOverrideInputSchema = z
  .object({
    scope_type: rateLimitOverrideScopeSchema,
    scope_id: z.uuid(),
    model_id: z.uuid(),
    rpm_limit: z.number().int().min(0).max(1_000_000).nullable().optional(),
    tpm_limit: z.number().int().min(0).max(9_007_199_254_740_991).nullable().optional(),
    max_concurrency: z.number().int().min(0).max(100_000).nullable().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const hasAny =
      (v.rpm_limit !== undefined && v.rpm_limit !== null) ||
      (v.tpm_limit !== undefined && v.tpm_limit !== null) ||
      (v.max_concurrency !== undefined && v.max_concurrency !== null);
    if (!hasAny) {
      ctx.addIssue({
        code: "custom",
        path: ["rpm_limit"],
        message: "At least one of rpm_limit, tpm_limit, or max_concurrency must be set",
      });
    }
    if (v.scope_type === "API_KEY") {
      if (v.rpm_limit === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["rpm_limit"],
          message: "API_KEY scope rpm_limit must be >= 1",
        });
      }
      if (v.tpm_limit === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["tpm_limit"],
          message: "API_KEY scope tpm_limit must be >= 1",
        });
      }
      if (v.max_concurrency === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["max_concurrency"],
          message: "API_KEY scope max_concurrency must be >= 1",
        });
      }
    }
  });

export type UpsertRateLimitOverrideInput = z.infer<typeof upsertRateLimitOverrideInputSchema>;

export const upsertKeyModelLimitInputSchema = z
  .object({
    rpm_limit: z.number().int().min(1).max(1_000_000).nullable().optional(),
    tpm_limit: z.number().int().min(1).max(9_007_199_254_740_991).nullable().optional(),
    max_concurrency: z.number().int().min(1).max(100_000).nullable().optional(),
  })
  .strict()
  .refine(
    (v) =>
      (v.rpm_limit !== undefined && v.rpm_limit !== null) ||
      (v.tpm_limit !== undefined && v.tpm_limit !== null) ||
      (v.max_concurrency !== undefined && v.max_concurrency !== null),
    { message: "At least one of rpm_limit, tpm_limit, or max_concurrency must be set" },
  );

export type UpsertKeyModelLimitInput = z.infer<typeof upsertKeyModelLimitInputSchema>;

export const rateLimitOverrideViewSchema = z
  .object({
    id: z.uuid(),
    scope_type: rateLimitOverrideScopeSchema,
    scope_id: z.uuid(),
    organization_id: z.uuid(),
    api_key_id: z.uuid().nullable(),
    model_id: z.uuid(),
    model_public_id: z.string().min(1).max(150).optional(),
    rpm_limit: z.number().int().min(0).nullable(),
    tpm_limit: z.number().int().min(0).nullable(),
    max_concurrency: z.number().int().min(0).nullable(),
    created_at: z.iso.datetime({ offset: true }),
    updated_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type RateLimitOverrideView = z.infer<typeof rateLimitOverrideViewSchema>;

export const rateLimitOverridesQuerySchema = z
  .object({
    organization_id: z.uuid().optional(),
    api_key_id: z.uuid().optional(),
    model_id: z.uuid().optional(),
    scope_type: rateLimitOverrideScopeSchema.optional(),
  })
  .strict();

export const unlockOrgIpAllowlistInputSchema = z
  .object({
    clear_cidrs: z.boolean().default(false),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

export type UnlockOrgIpAllowlistInput = z.infer<typeof unlockOrgIpAllowlistInputSchema>;
