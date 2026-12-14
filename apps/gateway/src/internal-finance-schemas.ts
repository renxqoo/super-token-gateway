import type { Context } from "hono";
import { z } from "zod";
import {
  assertKnownQueryParameters,
  fiatCurrencySchema,
  GatewayError,
  usageSchema,
} from "@gateway/contracts";
import {
  currencySchema,
  positiveAtomsSchema,
  operationEnum,
  nonNegativeAtomsSchema,
  signedAtomsSchema,
  type AdminContext,
  parseUuid,
  parseBody,
} from "./internal-request.ts";

export const creditWalletSchema = z
  .object({
    currency: currencySchema.default("USD"),
    external_ref: z.string().min(1).max(200),
    amount_atoms: positiveAtomsSchema,
    kind: z.enum(["CASH", "GRANT"]).default("CASH"),
    priority: z.number().int().min(0).max(10000).optional(),
    expires_at: z.iso.datetime().nullable().optional(),
    models: z.array(z.string().min(1).max(150)).max(1000).optional(),
    operations: z.array(operationEnum).max(32).optional(),
    reason: z.string().max(500).optional(),
  })
  .strict();

export const creditPolicySchema = z
  .object({
    currency: currencySchema.default("USD"),
    expected_version: nonNegativeAtomsSchema,
    credit_limit_atoms: nonNegativeAtomsSchema,
    policy: z.enum(["GIFT_FIRST", "CASH_FIRST", "EARLIEST_EXPIRY"]).optional(),
  })
  .strict();

export const refundChargeSchema = z
  .object({
    external_ref: z.string().min(1).max(200),
    amount_atoms: positiveAtomsSchema,
    reason: z.string().min(1).max(500),
  })
  .strict();

export const adjustChargeSchema = z
  .object({
    external_ref: z.string().min(1).max(200),
    delta_atoms: signedAtomsSchema,
    reason: z.string().min(1).max(500),
  })
  .strict();

export const adjustWalletSchema = z
  .object({
    currency: currencySchema.default("USD"),
    external_ref: z.string().min(1).max(200),
    delta_atoms: signedAtomsSchema,
    lot_kind: z.enum(["CASH", "GRANT"]).optional(),
    force_debt: z.boolean().optional(),
    target_lot_id: z.uuid().optional(),
    reverse_adjustment_ref: z.string().min(1).max(190).optional(),
    point_refund_debit: z.literal(true).optional(),
    reason: z.string().min(1).max(500),
  })
  .strict();

export const setWalletFreezeSchema = z
  .object({
    currency: currencySchema.default("USD"),
    frozen: z.boolean(),
    reason: z.string().min(1).max(500),
  })
  .strict();

export const rechargeSupplierSchema = z
  .object({
    currency: fiatCurrencySchema.default("USD"),
    external_ref: z.string().min(1).max(200),
    amount_atoms: positiveAtomsSchema,
    reason: z.string().max(500).optional(),
  })
  .strict();

export const adjustSupplierBalanceSchema = z
  .object({
    currency: fiatCurrencySchema.default("USD"),
    external_ref: z.string().min(1).max(200),
    delta_atoms: signedAtomsSchema,
    allow_negative: z.boolean().optional(),
    reason: z.string().min(1).max(500),
  })
  .strict();

export const resolveRequestSchema = z
  .object({
    action: z.enum(["SETTLE", "RELEASE", "OPEN_REVIEW", "CONFIRM_CHARGE", "REFUND_REMAINDER"]),
    operation_id: z.uuid().optional(),
    expected_sequence: z.int().nonnegative().optional(),
    evidence_ref: z.string().trim().min(1).max(512).optional(),
    scope: z.enum(["CUSTOMER", "ALL"]).optional(),
    billing_price_id: z.uuid().optional(),
    usage: usageSchema.optional(),
    supplier_cost_atoms: nonNegativeAtomsSchema.optional(),
    supplier_cost_version_id: z.uuid().optional(),
    reason: z.string().min(1).max(500),
  })
  .strict();

const supplierResolutionFields = {
  operation_id: resolveRequestSchema.shape.operation_id,
  expected_sequence: resolveRequestSchema.shape.expected_sequence,
  reason: resolveRequestSchema.shape.reason,
  evidence_ref: z.string().trim().min(1).max(512),
};

export const resolveSupplierAttemptSchema = z.discriminatedUnion("action", [
  z.object({ ...supplierResolutionFields, action: z.literal("RELEASE") }).strict(),
  z
    .object({
      ...supplierResolutionFields,
      action: z.literal("SETTLE"),
      supplier_cost_atoms: nonNegativeAtomsSchema,
    })
    .strict(),
  z
    .object({
      ...supplierResolutionFields,
      action: z.literal("CONFIRM_OVERRUN"),
      supplier_cost_atoms: nonNegativeAtomsSchema,
      auto_adjust: z.boolean().optional(),
      allow_negative: z.boolean().optional(),
    })
    .strict(),
]);

const supplierReceiptFields = {
  account_id: z.uuid(),
  channel_id: z.uuid(),
  currency: fiatCurrencySchema,
  provider_request_id: z.string().regex(/^[A-Za-z0-9._:/-]{1,256}$/),
  evidence_ref: z.string().trim().min(1).max(512),
};

const reconciliationReceiptFields = {
  ...supplierReceiptFields,
  request_id: z.uuid(),
  attempt_id: z.uuid(),
  match_reason: z.string().trim().min(1).max(500).optional(),
};

export const supplierWebhookReceiptSchema = z.strictObject({
  ...supplierReceiptFields,
  source: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  revision: z.number().int().positive(),
  supplier_cost_atoms: nonNegativeAtomsSchema.nullable(),
});

export const reconciliationReceiptSchema = z.discriminatedUnion("verdict", [
  z.object({ ...reconciliationReceiptFields, verdict: z.literal("NOT_EXECUTED") }).strict(),
  z
    .object({
      ...reconciliationReceiptFields,
      verdict: z.literal("FINAL"),
      supplier_cost_atoms: nonNegativeAtomsSchema,
      customer_usage: usageSchema.optional(),
    })
    .strict(),
]);

export const reconciliationPolicySchema = z
  .object({
    billing_account_id: z.uuid().nullable().optional(),
    channel_id: z.uuid(),
    supplier_currency: fiatCurrencySchema,
    enabled: z.boolean().default(false),
    include_historical: z.boolean().default(false),
    age_seconds: z.number().int().positive().max(2_147_483_647),
    max_customer_atoms: positiveAtomsSchema,
    limit_atoms: positiveAtomsSchema,
  })
  .strict();

export const claimEventsSchema = z
  .object({
    consumer: z.string().min(1).max(120).default("default"),
    limit: z.number().int().min(1).max(500).default(100),
  })
  .strict();

export const ackEventsSchema = z
  .object({
    consumer: z.string().min(1).max(120).default("default"),
    lease_token: z.uuid(),
    through_seq: nonNegativeAtomsSchema,
  })
  .strict();

export function requireConsumer(c: AdminContext, consumer: string): void {
  const principal = c.get("principal");
  if (!principal.consumers.includes(consumer)) {
    throw new GatewayError(403, "forbidden", "Consumer is outside the credential scope");
  }
}

export function billingAccountFilter(c: Context, ...otherFilters: string[]) {
  assertKnownQueryParameters(c.req.query(), ["billing_account_id", ...otherFilters]);
  const id = c.req.query("billing_account_id");
  return id === undefined ? undefined : parseUuid(id, "billing_account_id");
}

const keysetPaginationSchema = z
  .object({
    pagination: z.literal("keyset").optional(),
    before_created_at: z.iso.datetime().optional(),
    before_id: z.uuid().optional(),
  })
  .refine(
    ({ pagination, before_created_at, before_id }) =>
      Boolean(before_created_at) === Boolean(before_id) && (!before_id || pagination === "keyset"),
    { message: "A keyset boundary requires before_created_at and before_id" },
  );

const ledgerEntryKeysetSchema = z
  .object({
    pagination: z.literal("keyset").optional(),
    before_created_at: z.iso.datetime().optional(),
    before_journal_id: z.uuid().optional(),
    before_ordinal: z.coerce.number().int().min(0).max(32767).optional(),
  })
  .refine(
    ({ pagination, before_created_at, before_journal_id, before_ordinal }) => {
      const hasAny =
        before_created_at !== undefined ||
        before_journal_id !== undefined ||
        before_ordinal !== undefined;
      const hasAll =
        before_created_at !== undefined &&
        before_journal_id !== undefined &&
        before_ordinal !== undefined;
      return (!hasAny || hasAll) && (!hasAny || pagination === "keyset");
    },
    {
      message:
        "A ledger entry keyset boundary requires before_created_at, before_journal_id, and before_ordinal",
    },
  );

export function ledgerEntryListPagination(c: Context) {
  const query = parseBody(ledgerEntryKeysetSchema, c.req.query());
  const limit = c.req.query("limit") ? Number(c.req.query("limit")) : undefined;
  const offset = c.req.query("offset") ? Number(c.req.query("offset")) : undefined;
  const size = limit !== undefined && Number.isFinite(limit) ? { limit } : {};
  if (query.pagination === "keyset") {
    if (offset !== undefined) {
      throw new GatewayError(400, "validation_error", "Keyset pagination cannot use offset");
    }
    return {
      ...size,
      cursor:
        query.before_created_at && query.before_journal_id && query.before_ordinal !== undefined
          ? {
              before_created_at: query.before_created_at,
              before_journal_id: query.before_journal_id,
              before_ordinal: query.before_ordinal,
            }
          : null,
    };
  }
  return { ...size, ...(offset !== undefined && Number.isFinite(offset) ? { offset } : {}) };
}

const isoRangeSchema = z
  .object({
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
  })
  .refine(({ from, to }) => !(from && to && Date.parse(from) >= Date.parse(to)), {
    message: "from must be earlier than to",
  });

export function parseIsoRange(c: Context) {
  return parseBody(isoRangeSchema, {
    from: c.req.query("from"),
    to: c.req.query("to"),
  });
}

export function financeListPagination(c: Context) {
  const query = parseBody(keysetPaginationSchema, c.req.query());
  const limit = c.req.query("limit") ? Number(c.req.query("limit")) : undefined;
  const offset = c.req.query("offset") ? Number(c.req.query("offset")) : undefined;
  const size = limit !== undefined && Number.isFinite(limit) ? { limit } : {};
  if (query.pagination === "keyset") {
    if (offset !== undefined) {
      throw new GatewayError(400, "validation_error", "Keyset pagination cannot use offset");
    }
    return {
      ...size,
      cursor:
        query.before_created_at && query.before_id
          ? { before_created_at: query.before_created_at, before_id: query.before_id }
          : null,
    };
  }
  return { ...size, ...(offset !== undefined && Number.isFinite(offset) ? { offset } : {}) };
}
