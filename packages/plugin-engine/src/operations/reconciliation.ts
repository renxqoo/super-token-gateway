import { isPlainObject } from "@gateway/ai/values";
import { numberLiteral, providerReconciliationIdFromBody } from "@gateway/ai";
import {
  normalizeSupplierReceiptCost,
  supplierCostAtomsPattern,
  supplierReceiptPageLimit,
} from "@gateway/contracts";
import { createHash } from "node:crypto";

const forbiddenPathParts = new Set(["__proto__", "prototype", "constructor"]);

function fieldPath(value: unknown, fallback: string): string[] {
  const field = value ?? fallback;
  if (
    typeof field !== "string" ||
    field.length > 128 ||
    !/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(field)
  )
    throw Error("Invalid reconciliation receipt field path");
  const parts = field.split(".");
  if (parts.some((part) => forbiddenPathParts.has(part)))
    throw Error("Invalid reconciliation receipt field path");
  return parts;
}

function getField(value: unknown, path: string[]): unknown {
  for (const part of path) {
    if (!isPlainObject(value) || !Object.hasOwn(value, part)) return;
    value = value[part];
  }
  return value;
}

type Receipt = { provider_request_id: string; evidence_ref: string } & (
  { verdict: "FINAL"; supplier_cost_atoms: string } | { verdict: "NOT_EXECUTED" }
);

const referencePattern = /^[A-Za-z0-9._:/-]{1,256}$/;

export function createReconciliationReceiptAdapter(
  config: Record<string, unknown>,
  normalizeCost: (value: string) => string | undefined = (value) => value,
) {
  const finalValue = config.final_value ?? "FINAL";
  const notExecutedValue = config.not_executed_value ?? null;
  if (
    (!(typeof finalValue === "string" && finalValue.length > 0 && finalValue.length <= 64) &&
      typeof finalValue !== "boolean" &&
      !Number.isSafeInteger(finalValue)) ||
    (notExecutedValue !== null &&
      (typeof notExecutedValue !== "string" ||
        !notExecutedValue ||
        notExecutedValue.length > 64)) ||
    finalValue === notExecutedValue
  )
    throw Error("Invalid reconciliation connector verdict");

  const statusPath = fieldPath(config.status_path, "verdict");
  const requestIdPath = fieldPath(config.request_id_path, "provider_request_id");
  const evidencePath = fieldPath(config.evidence_path, "evidence_ref");
  const currencyPath = fieldPath(config.currency_path, "currency");
  const costPath = fieldPath(config.cost_path, "supplier_cost_atoms");
  const costKey = costPath.at(-1)!;
  const costParent = costPath.slice(0, -1);

  return function readReceipt(
    raw: unknown,
    expected: { providerRequestId?: string; currency: string },
  ): Receipt | undefined {
    const id = providerReconciliationIdFromBody(raw, requestIdPath);
    if (
      typeof id !== "string" ||
      !referencePattern.test(id) ||
      (expected.providerRequestId !== undefined && id !== expected.providerRequestId) ||
      (config.currency_source !== "configured" && getField(raw, currencyPath) !== expected.currency)
    )
      return;
    const evidence = getField(raw, evidencePath);
    if (typeof evidence !== "string" || !referencePattern.test(evidence)) return;
    const status = getField(raw, statusPath);
    const parent = getField(raw, costParent);
    const cost =
      isPlainObject(parent) && Object.hasOwn(parent, costKey) ? parent[costKey] : undefined;
    let atoms: string | undefined;
    const literal =
      typeof cost === "number" &&
      config.cost_format === "scaled_integer" &&
      Number.isSafeInteger(cost) &&
      isPlainObject(parent) &&
      numberLiteral(parent, costKey) === undefined
        ? String(cost)
        : cost;
    if (typeof literal === "string" && literal.length <= 57) {
      try {
        atoms = normalizeCost(literal);
      } catch {
        return;
      }
    }
    if (status === finalValue && atoms !== undefined && supplierCostAtomsPattern.test(atoms)) {
      return {
        provider_request_id: id,
        evidence_ref: evidence,
        verdict: "FINAL",
        supplier_cost_atoms: atoms,
      };
    }
    if (
      notExecutedValue !== null &&
      status === notExecutedValue &&
      (cost === undefined || cost === null || atoms === "0")
    ) {
      return { provider_request_id: id, evidence_ref: evidence, verdict: "NOT_EXECUTED" };
    }
  };
}

export function readReconciliationNotification(raw: unknown, config: Record<string, unknown>) {
  const id = providerReconciliationIdFromBody(
    raw,
    fieldPath(config.request_id_path, "provider_request_id"),
  );
  const evidence = getField(raw, fieldPath(config.evidence_path, "evidence_ref"));
  if (
    typeof id !== "string" ||
    !referencePattern.test(id) ||
    typeof evidence !== "string" ||
    !referencePattern.test(evidence)
  )
    return;
  return { provider_request_id: id, evidence_ref: evidence };
}

export function configuredReceiptReader(config: Record<string, unknown>) {
  return createReconciliationReceiptAdapter(config, (value) =>
    normalizeSupplierReceiptCost(value, config.cost_format, config.cost_divisor),
  );
}

export function readSupplierReceiptPage(
  raw: unknown,
  paths: {
    items_path: string;
    next_cursor_path?: string | undefined;
    filter?: { path: string; equals: string | number | boolean } | undefined;
  },
) {
  const items = getField(raw, fieldPath(paths.items_path, "items"));
  const cursor = paths.next_cursor_path
    ? getField(raw, fieldPath(paths.next_cursor_path, "next_cursor"))
    : null;
  if (!Array.isArray(items) || items.length > supplierReceiptPageLimit) return;
  if (cursor !== null && (typeof cursor !== "string" || cursor.length > 512 || !cursor.length))
    return;
  if (!paths.filter) return { items: items as unknown[], cursor };
  const { path, equals } = paths.filter;
  const filterPath = fieldPath(path, path);
  const filtered = [];
  for (const item of items as unknown[]) {
    const value = getField(item, filterPath);
    if (value === undefined) return;
    if (value === equals) filtered.push(item);
  }
  return { items: filtered, cursor };
}

export function supplierPollTokenEnvName(credential: string, channelId: string, origin: string) {
  const scope = createHash("sha256")
    .update(channelId.toLowerCase() + "\n" + origin)
    .digest("hex")
    .slice(0, 24)
    .toUpperCase();
  return `SUPPLIER_POLL_TOKEN_${credential}_${scope}`;
}
