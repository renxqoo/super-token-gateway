import { GatewayError } from "@gateway/contracts";

export type IncomingOutboxEvent = {
  seq?: string | number | null;
  event_id: string;
  kind: string;
  request_id?: string | null;
  billing_account_id?: string | null;
  payload?: Record<string, unknown>;
  created_at?: string;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE64URL_UUID_RE = /^[A-Za-z0-9_-]{22}$/;
const V2_ROW_LENGTH = 15;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

function decodeOutboxUuid(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (UUID_RE.test(value)) return value.toLowerCase();
  if (!BASE64URL_UUID_RE.test(value)) return null;
  const buf = Buffer.from(value, "base64url");
  if (buf.length !== 16 || buf.toString("base64url") !== value) return null;
  const hex = buf.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function invalidBatch(message: string): never {
  throw new GatewayError(400, "invalid_outbox_batch", message);
}

function readDictArray<T>(
  dict: Record<string, unknown>,
  key: string,
  check: (value: unknown) => value is T,
): T[] {
  const raw = dict[key];
  if (!Array.isArray(raw)) {
    invalidBatch(`billing.settled_batch v2 dict.${key} must be an array`);
  }
  for (const entry of raw) {
    if (!check(entry)) {
      invalidBatch(`billing.settled_batch v2 dict.${key} contains an invalid entry`);
    }
  }
  return raw as T[];
}

function readDictUuidArray(dict: Record<string, unknown>, key: string): string[] {
  const raw = dict[key];
  if (!Array.isArray(raw)) {
    invalidBatch(`billing.settled_batch v2 dict.${key} must be an array`);
  }
  const decoded = Array.from<string>({ length: raw.length });
  for (let i = 0; i < raw.length; i++) {
    const id = decodeOutboxUuid(raw[i]);
    if (!id) {
      invalidBatch(`billing.settled_batch v2 dict.${key} contains an invalid entry`);
    }
    decoded[i] = id;
  }
  return decoded;
}

function readDictNullableUuidArray(dict: Record<string, unknown>, key: string): (string | null)[] {
  const raw = dict[key];
  if (!Array.isArray(raw)) {
    invalidBatch(`billing.settled_batch v2 dict.${key} must be an array`);
  }
  const decoded = Array.from<string | null>({ length: raw.length });
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (entry === null) {
      decoded[i] = null;
      continue;
    }
    const id = decodeOutboxUuid(entry);
    if (!id) {
      invalidBatch(`billing.settled_batch v2 dict.${key} contains an invalid entry`);
    }
    decoded[i] = id;
  }
  return decoded;
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function resolveDictIndex<T>(values: readonly T[], index: unknown, field: string): T {
  if (
    typeof index !== "number" ||
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index >= values.length
  ) {
    invalidBatch(`billing.settled_batch v2 row ${field} index out of bounds`);
  }
  return values[index]!;
}

function expandBatchV1(
  ev: IncomingOutboxEvent,
  payload: Record<string, unknown>,
  expanded: IncomingOutboxEvent[],
): void {
  const rawItems = payload.items;
  if (!Array.isArray(rawItems)) {
    invalidBatch("billing.settled_batch payload.items must be an array");
  }
  for (const item of rawItems) {
    if (!isRecord(item)) {
      invalidBatch("billing.settled_batch items must be objects");
    }
    if (!isUuid(item.event_id)) {
      invalidBatch("billing.settled_batch item event_id must be a valid UUID");
    }
    let billingAccountId: string | null;
    if (rawItems.length > 1) {
      if (!isUuid(item.billing_account_id)) {
        invalidBatch(
          "billing.settled_batch multi-item batch requires a valid billing_account_id UUID on every item",
        );
      }
      billingAccountId = item.billing_account_id;
    } else if (item.billing_account_id !== undefined && item.billing_account_id !== null) {
      if (!isUuid(item.billing_account_id)) {
        invalidBatch("billing.settled_batch item billing_account_id must be a valid UUID");
      }
      billingAccountId = item.billing_account_id;
    } else {
      billingAccountId = ev.billing_account_id ?? null;
    }
    expanded.push({
      ...(ev.seq !== undefined ? { seq: ev.seq } : {}),
      event_id: item.event_id,
      kind: "billing.settled",
      request_id: typeof item.request_id === "string" ? item.request_id : null,
      billing_account_id: billingAccountId,
      payload: item,
      ...(ev.created_at !== undefined ? { created_at: ev.created_at } : {}),
    });
  }
}

function expandBatchV2(
  ev: IncomingOutboxEvent,
  payload: Record<string, unknown>,
  expanded: IncomingOutboxEvent[],
): void {
  const dict = payload.dict;
  if (!isRecord(dict)) {
    invalidBatch("billing.settled_batch v2 payload.dict must be an object");
  }
  const rows = payload.rows;
  if (!Array.isArray(rows)) {
    invalidBatch("billing.settled_batch v2 payload.rows must be an array");
  }
  if (
    payload.count !== undefined &&
    (typeof payload.count !== "number" ||
      !Number.isSafeInteger(payload.count) ||
      payload.count !== rows.length)
  ) {
    invalidBatch("billing.settled_batch v2 payload.count must match payload.rows.length");
  }
  const accounts = readDictUuidArray(dict, "accounts");
  const keys = readDictNullableUuidArray(dict, "keys");
  const channels = readDictUuidArray(dict, "channels");
  const models = readDictArray(dict, "models", isString);
  const operations = readDictArray(dict, "operations", isString);
  const currencies = readDictArray(dict, "currencies", isString);
  const overrides = readDictNullableUuidArray(dict, "overrides");
  const balances = readDictArray(dict, "balances", isString);
  const usages = readDictArray(dict, "usages", isRecord);

  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== V2_ROW_LENGTH) {
      invalidBatch("billing.settled_batch v2 row must be a 15-element tuple");
    }
    const [
      rawEventId,
      rawChargeId,
      rawRequestId,
      rawAttemptId,
      acctIdx,
      keyIdx,
      channelIdx,
      modelIdx,
      opIdx,
      curIdx,
      overrideIdx,
      balIdx,
      usageIdx,
      customerAtoms,
      supplierCostAtoms,
    ] = row as readonly unknown[];
    const eventId = decodeOutboxUuid(rawEventId);
    if (!eventId) {
      invalidBatch("billing.settled_batch v2 row event_id must be a valid UUID");
    }
    const chargeId = decodeOutboxUuid(rawChargeId);
    if (!chargeId) {
      invalidBatch("billing.settled_batch v2 row charge_id must be a valid UUID");
    }
    const requestId = decodeOutboxUuid(rawRequestId);
    if (!requestId) {
      invalidBatch("billing.settled_batch v2 row request_id must be a valid UUID");
    }
    const attemptId = decodeOutboxUuid(rawAttemptId);
    if (!attemptId) {
      invalidBatch("billing.settled_batch v2 row attempt_id must be a valid UUID");
    }
    const billingAccountId = resolveDictIndex(accounts, acctIdx, "accounts");
    const apiKeyId = resolveDictIndex(keys, keyIdx, "keys");
    const channelId = resolveDictIndex(channels, channelIdx, "channels");
    const model = resolveDictIndex(models, modelIdx, "models");
    const operation = resolveDictIndex(operations, opIdx, "operations");
    const currency = resolveDictIndex(currencies, curIdx, "currencies");
    const pricingOverrideId = resolveDictIndex(overrides, overrideIdx, "overrides");
    const walletAvailableAtoms = resolveDictIndex(balances, balIdx, "balances");
    const usage = resolveDictIndex(usages, usageIdx, "usages");
    if (typeof customerAtoms !== "string" || typeof supplierCostAtoms !== "string") {
      invalidBatch("billing.settled_batch v2 row atoms must be strings");
    }
    expanded.push({
      ...(ev.seq !== undefined ? { seq: ev.seq } : {}),
      event_id: eventId,
      kind: "billing.settled",
      request_id: requestId,
      billing_account_id: billingAccountId,
      payload: {
        event_id: eventId,
        charge_id: chargeId,
        request_id: requestId,
        billing_account_id: billingAccountId,
        api_key_id: apiKeyId,
        attempt_id: attemptId,
        channel_id: channelId,
        model,
        operation,
        currency,
        pricing_override_id: pricingOverrideId,
        usage,
        customer_atoms: customerAtoms,
        funded_atoms: customerAtoms,
        debt_atoms: "0",
        supplier_cost_atoms: supplierCostAtoms,
        outcome: "SETTLED",
        wallet_available_atoms: walletAvailableAtoms,
      },
      ...(ev.created_at !== undefined ? { created_at: ev.created_at } : {}),
    });
  }
}

export function expandIncomingOutboxEvents(
  events: readonly IncomingOutboxEvent[],
): IncomingOutboxEvent[] {
  const expanded: IncomingOutboxEvent[] = [];
  for (const ev of events) {
    if (ev.kind !== "billing.settled_batch") {
      expanded.push(ev);
      continue;
    }
    if (!isRecord(ev.payload)) {
      invalidBatch("billing.settled_batch payload must be an object");
    }
    const version = ev.payload.version;
    if (version === undefined || version === 1) {
      expandBatchV1(ev, ev.payload, expanded);
    } else if (version === 2) {
      expandBatchV2(ev, ev.payload, expanded);
    } else {
      invalidBatch("billing.settled_batch payload.version is unsupported");
    }
  }
  return expanded;
}
