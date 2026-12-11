import { createSupplierReceiptInbox } from "@gateway/ledger";
import { z } from "zod";
import type { Usage } from "@gateway/ai/values";
import { usageSchema } from "@gateway/contracts";
import {
  reconciliationReceiptSchema,
  supplierWebhookReceiptSchema,
} from "./internal-finance-schemas.ts";
import { parseUuid } from "./internal-request.ts";
import type { InternalApiDeps, InternalJsonRoute } from "./internal-route-types.ts";

export function registerInternalFinanceReceiptRoutes({
  jsonRoute,
  deps,
}: {
  jsonRoute: InternalJsonRoute;
  deps: InternalApiDeps;
}) {
  jsonRoute(
    "POST",
    "/internal/v1/reconciliation/supplier-webhook-receipts",
    "finance",
    supplierWebhookReceiptSchema,
    async (c, receipt) =>
      c.json(await createSupplierReceiptInbox(deps.db, deps.ledger).receive(receipt)),
  );

  jsonRoute(
    "POST",
    "/internal/v1/reconciliation/receipts",
    "finance",
    z
      .object({
        receipts: z.array(reconciliationReceiptSchema).min(1).max(100),
      })
      .strict(),
    async (c, body) => {
      const actor = c.get("principal").id;
      const results = [];
      for (const receipt of body.receipts) {
        const result = await deps.ledger.submitReconciliationReceipt({
          ...receipt,
          ...(receipt.verdict === "FINAL" && receipt.customer_usage !== undefined
            ? { customer_usage: receipt.customer_usage as Usage }
            : {}),
          actor,
        });
        results.push({ attempt_id: receipt.attempt_id, ...result });
      }
      return c.json({ results });
    },
  );

  jsonRoute(
    "POST",
    "/internal/v1/reconciliation/receipts/:attemptId/review",
    "finance",
    z
      .object({
        action: z.enum(["RESUME", "DISMISS"]),
        review_evidence_ref: z.string().trim().min(1).max(512),
        reason: z.string().trim().min(1).max(500),
        customer_usage: usageSchema.nullable().optional(),
      })
      .strict(),
    async (c, body) => {
      const result = await deps.ledger.reviewReconciliationReceipt({
        ...body,
        attempt_id: parseUuid(c.req.param("attemptId"), "attemptId"),
        customer_usage: body.customer_usage as Usage | null | undefined,
        actor: c.get("principal").id,
      });
      return result
        ? c.json(result)
        : c.json(
            {
              error: {
                code: "reconciliation_review_conflict",
                message: "Only receipts awaiting review can be decided",
              },
            },
            409,
          );
    },
  );
}
