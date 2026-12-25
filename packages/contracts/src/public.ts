import { z } from "zod";
import { validateUsage } from "@gateway/kernel";
import { protocols, usageAliasTargets, type RequestPolicy } from "@gateway/ai/values";
import { quantityStringSchema } from "./billing.ts";

export const ADMIN_PLAYGROUND_SCOPE = "admin";

const parameterPath = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*(?:\.(?:[A-Za-z_][A-Za-z0-9_]*|[0-9]+|\*))*$/)
  .max(200);
const parameterRange = z
  .object({ minimum: z.number().finite().optional(), maximum: z.number().finite().optional() })
  .strict()
  .refine(
    (v) =>
      (v.minimum !== undefined || v.maximum !== undefined) &&
      !(v.minimum !== undefined && v.maximum !== undefined && v.minimum > v.maximum),
    "A parameter range requires ordered bounds",
  );
const parameterPolicySchema = z
  .object({
    allowed_parameters: z
      .array(
        z
          .string()
          .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
          .max(100),
      )
      .max(100)
      .optional(),
    blocked_parameters: z.array(parameterPath).max(100).optional(),
    parameter_ranges: z
      .record(parameterPath, parameterRange)
      .refine((v) => Object.keys(v).length <= 100, "Too many parameter ranges")
      .optional(),
  })
  .strict();
export const upstreamParameterPolicySchema = parameterPolicySchema.extend({
  parameter_values: z
    .record(parameterPath, z.array(z.string().min(1).max(200)).min(1).max(100))
    .refine((v) => Object.keys(v).length <= 100, "Too many parameter value lists")
    .optional(),
});
export const requestPolicySchema = parameterPolicySchema.extend({
  conversion_mode: z.enum(["strict", "compat"]).optional(),
  upstream: z.partialRecord(z.enum(protocols), upstreamParameterPolicySchema).optional(),
}) satisfies z.ZodType<RequestPolicy>;
export const usageSchema = z
  .partialRecord(z.enum(usageAliasTargets), quantityStringSchema)
  .superRefine((usage, context) => {
    try {
      validateUsage(usage);
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      context.addIssue({ code: "custom", message: error.message });
    }
  });
