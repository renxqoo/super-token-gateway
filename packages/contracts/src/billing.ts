import { z } from "zod";
import { SERVICE_POINTS } from "@gateway/kernel";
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

export const supplierBalanceQueryResponseSchema = z.object({
  items: z.array(
    z.object({
      account_id: z.uuid(),
      state: z.enum(["ACTIVE", "DISABLED", "RECONCILE_REQUIRED"]),
      balances: z.array(supplierCurrencyBalanceSchema),
    }),
  ),
});
