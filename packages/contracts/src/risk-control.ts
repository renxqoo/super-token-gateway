import { z } from "zod";

const IPV4_OCTET_RE = /^(?:0|[1-9][0-9]{0,2})$/;
const IPV6_HEXTET_RE = /^[0-9a-fA-F]{1,4}$/;
const CIDR_PREFIX_RE = /^(?:0|[1-9][0-9]{0,2})$/;

function isValidIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (!IPV4_OCTET_RE.test(part) || Number(part) > 255) return false;
  }
  return true;
}

function isValidIpv6(host: string): boolean {
  if (host.length === 0 || host.includes(":::")) return false;
  if (host.startsWith(":") && !host.startsWith("::")) return false;
  if (host.endsWith(":") && !host.endsWith("::")) return false;
  const halves = host.split("::");
  if (halves.length > 2) return false;
  const hasCompression = halves.length === 2;

  const leftParts = halves[0]!.length > 0 ? halves[0]!.split(":") : [];
  const rightParts = hasCompression && halves[1]!.length > 0 ? halves[1]!.split(":") : [];

  if (leftParts.some((p) => p.includes("."))) {
    if (hasCompression || leftParts.slice(0, -1).some((p) => p.includes("."))) return false;
  }
  if (rightParts.slice(0, -1).some((p) => p.includes("."))) return false;

  const allParts = [...leftParts, ...rightParts];
  let hextetCount = 0;
  for (let i = 0; i < allParts.length; i++) {
    const part = allParts[i]!;
    if (part.includes(".")) {
      if (i !== allParts.length - 1 || !isValidIpv4(part)) return false;
      hextetCount += 2;
    } else if (IPV6_HEXTET_RE.test(part)) {
      hextetCount += 1;
    } else {
      return false;
    }
  }
  return hasCompression ? hextetCount < 8 : hextetCount === 8;
}

export function isValidIpCidr(value: string): boolean {
  const parts = value.split("/");
  if (parts.length > 2) return false;
  const host = parts[0] ?? "";
  let maxBits: number;
  if (isValidIpv4(host)) {
    maxBits = 32;
  } else if (isValidIpv6(host)) {
    maxBits = 128;
  } else {
    return false;
  }
  if (parts.length === 1) return true;
  const prefixText = parts[1]!;
  if (!CIDR_PREFIX_RE.test(prefixText)) return false;
  const prefix = Number(prefixText);
  return prefix >= 0 && prefix <= maxBits;
}

export const ipCidrStringSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(isValidIpCidr, "Invalid IPv4 or IPv6 CIDR");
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
