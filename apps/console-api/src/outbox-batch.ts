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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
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
    const rawItems = ev.payload?.items;
    if (!Array.isArray(rawItems)) {
      throw new GatewayError(
        400,
        "invalid_outbox_batch",
        "billing.settled_batch payload.items must be an array",
      );
    }
    for (const item of rawItems) {
      if (!isRecord(item)) {
        throw new GatewayError(
          400,
          "invalid_outbox_batch",
          "billing.settled_batch items must be objects",
        );
      }
      if (!isUuid(item.event_id)) {
        throw new GatewayError(
          400,
          "invalid_outbox_batch",
          "billing.settled_batch item event_id must be a valid UUID",
        );
      }
      let billingAccountId: string | null;
      if (rawItems.length > 1) {
        if (!isUuid(item.billing_account_id)) {
          throw new GatewayError(
            400,
            "invalid_outbox_batch",
            "billing.settled_batch multi-item batch requires a valid billing_account_id UUID on every item",
          );
        }
        billingAccountId = item.billing_account_id;
      } else if (item.billing_account_id !== undefined && item.billing_account_id !== null) {
        if (!isUuid(item.billing_account_id)) {
          throw new GatewayError(
            400,
            "invalid_outbox_batch",
            "billing.settled_batch item billing_account_id must be a valid UUID",
          );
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
  return expanded;
}
