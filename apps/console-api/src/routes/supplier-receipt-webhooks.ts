import { createHmac, timingSafeEqual } from "node:crypto";
import { GatewayError, readBounded } from "@gateway/contracts";
import { Hono } from "hono";
import type { GatewayClient } from "../gateway-client.ts";
import { supplierAccountingId, type SupplierAccountingConnection } from "@gateway/contracts";
import {
  configuredReceiptReader,
  parseSupplierReceiptJson,
  readReconciliationNotification,
} from "@gateway/plugin-engine/operations";
import type { ConsoleEnv } from "./shared.ts";

function decodeSignature(
  source: NonNullable<SupplierAccountingConnection["webhook"]>,
  header: string,
): Buffer | undefined {
  if (!header.startsWith(source.signature_prefix)) return;
  const signature = header.slice(source.signature_prefix.length);
  const pattern =
    source.signature_encoding === "hex" ? /^[0-9a-fA-F]{64}$/ : /^[A-Za-z0-9+/]{43}=$/;
  if (pattern.test(signature)) return Buffer.from(signature, source.signature_encoding);
}

function fresh(timestamp: string): boolean {
  return /^\d{1,12}$/.test(timestamp) && Math.abs(Date.now() / 1_000 - Number(timestamp)) <= 300;
}

function signatureError() {
  return new GatewayError(401, "invalid_webhook_signature", "Invalid or expired receipt signature");
}

export function usableSupplierWebhookSecret(secret: string | undefined): secret is string {
  return !!secret && /^[\x21-\x7e]{32,512}$/.test(secret);
}

function matchesSignature(secret: string, timestamp: string, body: Uint8Array, signature: Buffer) {
  const expected = createHmac("sha256", secret)
    .update(timestamp + ".")
    .update(body)
    .digest();
  return fresh(timestamp) && timingSafeEqual(expected, signature);
}

function mapWebhook(
  source: NonNullable<SupplierAccountingConnection["webhook"]>,
  body: Uint8Array,
) {
  let payload: unknown;
  try {
    payload = parseSupplierReceiptJson(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    throw new GatewayError(400, "invalid_receipt_json", "Invalid receipt JSON");
  }
  const receipt =
    source.delivery === "notification"
      ? readReconciliationNotification(payload, source.receipt)
      : configuredReceiptReader(source.receipt)(payload, { currency: source.currency });
  if (!receipt || ("verdict" in receipt && receipt.verdict !== "FINAL"))
    throw new GatewayError(
      422,
      "invalid_supplier_receipt",
      "Invalid supplier receipt or notification",
    );
  return receipt;
}

export function previewSupplierWebhook(
  source: NonNullable<SupplierAccountingConnection["webhook"]>,
  secret: string | undefined,
  sample?: { body: string; timestamp?: string | undefined; signature?: string | undefined },
) {
  const credential = usableSupplierWebhookSecret(secret) ? "available" : "missing";
  if (!sample) return { credential };
  const bytes = new TextEncoder().encode(sample.body);
  if (bytes.length > 64 * 1024) return { credential, error: "body_too_large" };
  const supplied = sample.signature ? decodeSignature(source, sample.signature) : undefined;
  const signature =
    sample.signature || sample.timestamp
      ? supplied &&
        sample.timestamp &&
        usableSupplierWebhookSecret(secret) &&
        matchesSignature(secret, sample.timestamp, bytes, supplied)
        ? "verified"
        : "invalid"
      : "not_checked";
  try {
    return { credential, signature, receipt: mapWebhook(source, bytes) };
  } catch (error) {
    return {
      credential,
      signature,
      error: error instanceof GatewayError ? error.code : "invalid_supplier_receipt",
    };
  }
}

export function createSupplierReceiptWebhookRoutes(
  readSecret: (credential: string, source: string) => string | undefined,
  gateway: GatewayClient,
) {
  const app = new Hono<ConsoleEnv>();
  let inFlight = 0;
  app.post("/:source", async (c) => {
    const id = supplierAccountingId.safeParse(c.req.param("source"));
    if (!id.success) return c.notFound();
    if (inFlight >= 16) {
      c.header("Retry-After", "5");
      throw new GatewayError(503, "receipt_ingress_busy", "Receipt ingress is busy");
    }
    inFlight++;
    try {
      const connection = await gateway.ext
        .getSupplierAccountingWebhook(id.data, c.req.raw.signal)
        .catch((error: unknown) => {
          if (error instanceof GatewayError && error.status === 404) return undefined;
          throw error;
        });
      const source = connection?.webhook;
      if (!source) return c.notFound();
      const secret = readSecret(source.credential, id.data);
      if (!usableSupplierWebhookSecret(secret)) {
        throw new GatewayError(
          503,
          "receipt_source_unavailable",
          "Receipt source credentials are unavailable",
        );
      }
      const timestamp = c.req.header(source.timestamp_header) ?? "";
      const signature = decodeSignature(source, c.req.header(source.signature_header) ?? "");
      if (!signature || !fresh(timestamp)) throw signatureError();
      const deadline = AbortSignal.timeout(5_000);
      const body = await readBounded(
        c.req.raw.body,
        64 * 1024,
        AbortSignal.any([c.req.raw.signal, deadline]),
      ).catch((error: unknown) => {
        if (deadline.aborted) {
          throw new GatewayError(408, "receipt_body_timeout", "Timed out reading receipt body");
        }
        throw error;
      });
      if (!matchesSignature(secret, timestamp, body, signature)) throw signatureError();
      const receipt = mapWebhook(source, body);
      const result = await gateway.ext.submitSupplierWebhookReceipt(
        {
          source: connection.id,
          revision: connection.revision,
          account_id: connection.account_id,
          channel_id: connection.channel_id,
          currency: source.currency,
          provider_request_id: receipt.provider_request_id,
          evidence_ref: receipt.evidence_ref,
          supplier_cost_atoms:
            "supplier_cost_atoms" in receipt ? receipt.supplier_cost_atoms : null,
        },
        c.req.raw.signal,
      );
      if (result.status === "accepted") return c.json({ status: "accepted" }, 202);
      if (result.status === "replayed") return c.json({ status: "replayed" });
      if (result.status === "inbox_full" || result.status === "source_changed") {
        c.header("Retry-After", "30");
        throw new GatewayError(
          503,
          "receipt_source_unavailable",
          "Receipt intake is temporarily unavailable",
        );
      }
      if (result.status === "receipt_conflict") {
        throw new GatewayError(409, "supplier_receipt_conflict", "Supplier receipt needs review");
      }
      throw new GatewayError(502, "gateway_invalid_response", "Invalid supplier receipt response");
    } finally {
      inFlight--;
    }
  });
  return app;
}
