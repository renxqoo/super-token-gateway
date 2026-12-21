import { z } from "zod";
import { CURRENCY_DECIMALS, parseDecimalToAtoms } from "@gateway/kernel";
import { fiatCurrencySchema, providerBalanceQuerySchema } from "./billing.ts";

export const supplierAccountingId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
export const supplierReceiptBatchLimit = 100;
export const supplierReceiptPageLimit = 1000;

export function supplierWebhookSecretEnvName(credential: string, source: string): string {
  const escapedSource = source.toUpperCase().replaceAll("_", "_U").replaceAll("-", "_D");
  return `SUPPLIER_WEBHOOK_SECRET_${credential.length}_${credential}_${escapedSource}`;
}
const fieldPath = z
  .string()
  .regex(/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){0,15}$/)
  .max(128)
  .refine(
    (path) =>
      !path.split(".").some((part) => ["__proto__", "prototype", "constructor"].includes(part)),
  );
const headerName = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/i);
const credential = z.string().regex(/^[A-Z0-9_]{1,40}$/);
export const supplierCostAtomsPattern = /^(0|[1-9][0-9]{0,37})$/;
const costDivisor = /^[1-9][0-9]{0,19}$/;
const receiptStatusValue = z.union([z.string().min(1).max(64), z.int(), z.boolean()]);

export function normalizeSupplierReceiptCost(value: string, format: unknown, divisor: unknown) {
  if (format === "decimal") return parseDecimalToAtoms(value, { currency: "USD", allowZero: true });
  if (format !== "scaled_integer") return value;
  if (
    typeof divisor !== "string" ||
    !costDivisor.test(divisor) ||
    !supplierCostAtomsPattern.test(value)
  )
    return;
  const numerator = BigInt(value) * 10n ** BigInt(CURRENCY_DECIMALS.USD);
  const denominator = BigInt(divisor);
  return numerator % denominator === 0n ? String(numerator / denominator) : undefined;
}

const finalReceiptMapping = z.strictObject({
  request_id_path: fieldPath.optional(),
  status_path: fieldPath.optional(),
  evidence_path: fieldPath.optional(),
  currency_path: fieldPath.optional(),
  cost_path: fieldPath.optional(),
  final_value: receiptStatusValue.optional(),
  currency_source: z.enum(["field", "configured"]).optional(),
  cost_format: z.enum(["atoms", "decimal", "scaled_integer"]).default("atoms"),
  cost_divisor: z.string().regex(costDivisor).optional(),
});
const receiptMapping = finalReceiptMapping
  .extend({ not_executed_value: z.string().min(1).max(64).optional() })
  .refine(({ final_value, not_executed_value }) => (final_value ?? "FINAL") !== not_executed_value);

function validCostConfiguration(mapping: z.infer<typeof finalReceiptMapping>) {
  return (mapping.cost_format === "scaled_integer") === (mapping.cost_divisor !== undefined);
}

const webhookSettings = z
  .strictObject({
    delivery: z.enum(["final_receipt", "notification"]).default("final_receipt"),
    currency: fiatCurrencySchema,
    credential,
    timestamp_header: headerName.default("x-webhook-timestamp"),
    signature_header: headerName.default("x-webhook-signature"),
    signature_encoding: z.enum(["hex", "base64"]).default("hex"),
    signature_prefix: z
      .string()
      .max(16)
      .regex(/^[\x20-\x7e]*$/)
      .default(""),
    receipt: finalReceiptMapping.default({ cost_format: "atoms" }),
  })
  .refine(
    ({ timestamp_header, signature_header }) =>
      timestamp_header.toLowerCase() !== signature_header.toLowerCase(),
  )
  .refine(({ receipt }) => validCostConfiguration(receipt));

const pollSettings = z
  .strictObject({
    currency: fiatCurrencySchema,
    credential,
    endpoint: z.url().max(2000),
    request_id_parameter: z
      .string()
      .regex(/^[a-zA-Z0-9_-]{1,64}$/)
      .default("request_id"),
    timeout_ms: z.number().int().min(1).max(30_000).default(2500),
    interval_ms: z.number().int().min(1).max(2_147_483_647).default(60_000),
    max_interval_ms: z.number().int().min(1).max(2_147_483_647).optional(),
    receipt: receiptMapping.default({ cost_format: "atoms" }),
    page: z
      .strictObject({
        items_path: fieldPath,
        next_cursor_path: fieldPath.optional(),
        filter: z.strictObject({ path: fieldPath, equals: receiptStatusValue }).optional(),
        cursor_parameter: z
          .string()
          .regex(/^[a-zA-Z0-9_-]{1,64}$/)
          .default("cursor"),
      })
      .optional(),
  })
  .refine(
    (item) =>
      item.interval_ms > item.timeout_ms &&
      (item.max_interval_ms === undefined || item.max_interval_ms >= item.interval_ms) &&
      (!item.page || item.receipt.not_executed_value === undefined) &&
      validCostConfiguration(item.receipt),
  );

export const supplierAccountingWriteSchema = z
  .strictObject({
    account_id: z.uuid(),
    channel_id: z.uuid(),
    expected_revision: z.number().int().nonnegative(),
    active: z.boolean(),
    balance: providerBalanceQuerySchema.optional(),
    webhook: webhookSettings.optional(),
    poll: pollSettings.optional(),
    import_currency: fiatCurrencySchema.optional(),
  })
  .refine(
    ({ balance, webhook, poll, import_currency }) =>
      !!(balance || webhook || poll || import_currency),
  )
  .refine(
    ({ webhook, poll }) =>
      webhook?.delivery !== "notification" || (poll?.currency === webhook.currency && !poll.page),
    {
      path: ["poll"],
      message:
        "Notification delivery requires a per-request polling connector in the same currency",
    },
  );

const receiptReference = z.string().regex(/^[A-Za-z0-9._:/-]{1,256}$/);
export const supplierReceiptImportSchema = z.strictObject({
  revision: z.number().int().positive(),
  currency: fiatCurrencySchema,
  items: z
    .array(
      z.strictObject({
        provider_request_id: receiptReference,
        evidence_ref: receiptReference,
        supplier_cost_atoms: z.string().regex(supplierCostAtomsPattern),
      }),
    )
    .min(1)
    .max(supplierReceiptBatchLimit),
});

export type SupplierAccountingWrite = z.output<typeof supplierAccountingWriteSchema>;
export type SupplierAccountingConnection = Omit<SupplierAccountingWrite, "expected_revision"> & {
  id: string;
  revision: number;
};

export const supplierReceiptReviewOffset = z.coerce
  .number()
  .int()
  .min(0)
  .max(2_147_483_647)
  .default(0);

const supplierReceiptDecisionFields = {
  evidence_ref: z.string().min(1).max(512),
  expected_revision: z.number().int().positive(),
  reason: z.string().trim().min(1).max(500),
};

export const supplierReceiptDecisionSchema = z.discriminatedUnion("action", [
  z.strictObject({ ...supplierReceiptDecisionFields, action: z.enum(["RETRY", "ARCHIVE"]) }),
  z.strictObject({
    ...supplierReceiptDecisionFields,
    action: z.literal("ASSOCIATE"),
    request_id: z.uuid(),
    attempt_id: z.uuid(),
    evidence: z.enum(["original", "conflict"]),
  }),
]);

export const supplierReceiptReviewStatus = z.enum(["REVIEW", "ARCHIVED"]).default("REVIEW");

export const supplierAccountingPreflightSchema = z.strictObject({
  configuration: supplierAccountingWriteSchema,
  test_request_id: receiptReference.optional(),
  sample: z
    .strictObject({
      body: z.string().max(64 * 1024),
      timestamp: z.string().max(16).optional(),
      signature: z.string().max(128).optional(),
    })
    .optional(),
});
