import { operations } from "@gateway/ai/values";
import { z } from "zod";

const id = z.uuid().transform((value) => value.toLowerCase());
const operation = z.enum(operations);
const mode = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("STRICT") }),
  z.strictObject({
    mode: z.literal("REGULAR"),
    trigger: z.enum(["CUSTOMER", "SUPPLIER", "BOTH"]),
    fit_omitted_output_to_context: z.boolean().optional(),
    max_clamped_output_tokens: z.number().int().positive().max(2_147_483_647).optional(),
  }),
]);

const scope = z
  .strictObject({
    billing_account_id: id.optional(),
    model: z.string().trim().min(1).max(256).optional(),
    operation: z
      .union([
        operation,
        z
          .array(operation)
          .min(1)
          .max(operations.length)
          .refine((values) => new Set(values).size === values.length, {
            message: "Operations must be unique",
          })
          .meta({ uniqueItems: true }),
      ])
      .optional(),
    upstream_account_id: id.optional(),
    channel_id: z
      .union([
        id,
        z
          .array(id)
          .min(1)
          .refine((values) => new Set(values).size === values.length, {
            message: "Channel IDs must be unique",
          })
          .meta({ uniqueItems: true }),
      ])
      .optional(),
  })
  .refine((scope) => Object.values(scope).some((value) => value !== undefined), {
    message: "A scoped rule needs at least one filter",
  });

export const requestReservationPolicyInputSchema = z.strictObject({
  expected_revision: z.number().int().nonnegative(),
  dry_run: z.boolean().optional(),
  reason: z.string().trim().min(1).max(500),
  default_policy: mode,
  rules: z
    .array(z.strictObject({ id, name: z.string().trim().min(1).max(100), scope, policy: mode }))
    .max(100)
    .refine((rules) => new Set(rules.map((rule) => rule.id)).size === rules.length, {
      message: "Rule IDs must be unique",
    }),
});
