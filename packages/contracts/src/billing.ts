import { z } from "zod";
import { SERVICE_POINTS } from "@gateway/kernel";
import { assertSafeFieldPath } from "@gateway/ai";
export const currencySchema = z.string().regex(/^[A-Z]{3,8}$/);
export const fiatCurrencySchema = currencySchema.refine((unit) => unit !== SERVICE_POINTS, {
  message: "A fiat currency is required",
});
export const atomsSchema = z.string().regex(/^(0|[1-9][0-9]{0,37})$/);
export const quantityStringSchema = z.string().regex(/^(0|[1-9][0-9]{0,37})(\.[0-9]{1,18})?$/);

export const SUPPLIER_BALANCE_QUERY_PATH = "/internal/v1/supplier-balances";
export const SUPPLIER_BALANCE_QUERY_LIMIT = 200;
export const supplierBalanceAccountIdsSchema = z
  .array(z.uuid())
  .min(1)
  .max(SUPPLIER_BALANCE_QUERY_LIMIT);

const supplierCurrencyBalanceSchema = z.object({
  currency: fiatCurrencySchema,
  balance_atoms: z.string().regex(/^-?(0|[1-9][0-9]*)$/),
  reserved_atoms: z.string().regex(/^-?(0|[1-9][0-9]*)$/),
  spent_atoms: z.string().regex(/^-?(0|[1-9][0-9]*)$/),
});

export type SupplierCurrencyBalanceView = z.infer<typeof supplierCurrencyBalanceSchema>;

const balanceFieldPathSchema = z
  .string()
  .max(128)
  .refine((path) => {
    try {
      assertSafeFieldPath(path);
      return true;
    } catch {
      return false;
    }
  }, "Expected a safe dot-separated JSON field path");
const balanceUnitSchema = z
  .string()
  .min(1)
  .max(32)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_. -]*$/);

export const providerBalanceQuerySchema = z.strictObject({
  path: z
    .string()
    .max(256)
    .regex(/^\/(?:[A-Za-z0-9_~-][A-Za-z0-9_.~-]*\/)*[A-Za-z0-9_~-][A-Za-z0-9_.~-]*\/?$/),
  amount_path: balanceFieldPathSchema,
  unit: balanceUnitSchema,
  success: z
    .strictObject({
      path: balanceFieldPathSchema,
      equals: z.union([z.boolean(), z.int(), z.string().max(128)]),
    })
    .optional(),
  auth: z
    .discriminatedUnion("scheme", [
      z.strictObject({ scheme: z.literal("bearer") }),
      z.strictObject({
        scheme: z.literal("header"),
        header_name: z.string().regex(/^(?:api-key|x-(?!forwarded-)[a-z0-9-]{1,60})$/i),
      }),
      z.strictObject({ scheme: z.literal("none") }),
    ])
    .default({ scheme: "bearer" }),
});

export type ProviderBalanceQuery = z.infer<typeof providerBalanceQuerySchema>;

export const providerBalanceResponseSchema = z.object({
  channel_id: z.uuid(),
  amount: z.string().regex(/^-?(0|[1-9][0-9]{0,37})(\.[0-9]{1,18})?$/),
  unit: balanceUnitSchema,
  observed_at: z.iso.datetime(),
});

export type ProviderBalanceView = z.infer<typeof providerBalanceResponseSchema>;

export const supplierBalanceQueryResponseSchema = z.object({
  items: z.array(
    z.object({
      account_id: z.uuid(),
      state: z.enum(["ACTIVE", "DISABLED", "RECONCILE_REQUIRED"]),
      balances: z.array(supplierCurrencyBalanceSchema),
    }),
  ),
});
