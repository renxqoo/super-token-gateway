import {
  GatewayError,
  supplierAccountingId,
  supplierAccountingWriteSchema,
  supplierAccountingPreflightSchema,
  supplierReceiptDecisionSchema,
  supplierReceiptReviewOffset,
  supplierReceiptReviewPageSize,
  supplierReceiptReviewStatus,
  supplierReceiptImportSchema,
  SUPPLIER_BALANCE_QUERY_LIMIT,
} from "@gateway/contracts";
import { createSupplierAccountingRepository, createSupplierReceiptInbox } from "@gateway/ledger";
import { fetchSupplierAccountingBody, validateBaseUrl } from "@gateway/runtime";
import {
  configuredReceiptReader,
  parseSupplierReceiptJson,
  readSupplierReceiptPage,
  supplierPollTokenEnvName,
} from "@gateway/plugin-engine/operations";
import { fetchProviderBalance } from "./provider-balance.ts";
import { z } from "zod";
import { parseBody, parseUuid } from "./internal-request.ts";
import type { InternalApiDeps, InternalJsonRoute, InternalRoute } from "./internal-route-types.ts";

export function registerInternalSupplierAccountingRoutes({
  deps,
  route,
  jsonRoute,
}: {
  deps: InternalApiDeps;
  route: InternalRoute;
  jsonRoute: InternalJsonRoute;
}) {
  const connections = createSupplierAccountingRepository(deps.db);
  const inbox = createSupplierReceiptInbox(deps.db, deps.ledger);
  jsonRoute(
    "POST",
    "/internal/v1/supplier-accounting-preflight",
    "ops",
    supplierAccountingPreflightSchema.omit({ sample: true }),
    async (c, { configuration, test_request_id }) => {
      const { account_id, channel_id, balance, poll } = configuration;
      const channel = deps.snapshot.get().channels.get(channel_id.toLowerCase());
      if (channel?.account_id !== account_id.toLowerCase())
        throw new GatewayError(
          422,
          "invalid_connection_scope",
          "Connection must use its own account and channel",
        );
      const errorView = (error: unknown) => ({
        error: error instanceof GatewayError ? error.code : "invalid_accounting_configuration",
      });
      const balanceResult =
        balance &&
        fetchProviderBalance(
          { ...deps, readBalanceConnection: async () => ({ id: "preview", revision: 0, balance }) },
          account_id,
          channel_id,
          c.req.raw.signal,
        ).catch(errorView);
      const pollResult =
        poll &&
        (async () => {
          try {
            const endpoint = validateBaseUrl(poll.endpoint, false);
            if (endpoint.protocol !== "https:") return { error: "invalid_poll_endpoint" };
            const token =
              process.env[supplierPollTokenEnvName(poll.credential, channel_id, endpoint.origin)];
            if (!token || !/^[\x21-\x7e]{1,4096}$/.test(token))
              return { error: "poll_credential_missing" };
            if (!test_request_id && !poll.page) return { status: "credential_available" };
            if (!deps.transport) return { error: "upstream_transport_unavailable" };
            const url = new URL(endpoint);
            if (test_request_id && !poll.page)
              url.searchParams.set(poll.request_id_parameter, test_request_id);
            const body = await fetchSupplierAccountingBody(
              deps.transport,
              url,
              token,
              poll.timeout_ms,
              c.req.raw.signal,
              poll.page ? "page" : "receipt",
            );
            const raw = parseSupplierReceiptJson(body);
            const readReceipt = configuredReceiptReader(poll.receipt);
            if (poll.page) {
              const page = readSupplierReceiptPage(raw, poll.page);
              if (page && !page.items.length) return { status: "no_sample", mapped_rows: 0 };
              const valid = page?.items.every(
                (item) => readReceipt(item, { currency: poll.currency })?.verdict === "FINAL",
              );
              return valid
                ? { status: "verified", mapped_rows: page!.items.length }
                : { error: "invalid_poll_page" };
            }
            const receipt = readReceipt(raw, {
              currency: poll.currency,
              ...(test_request_id ? { providerRequestId: test_request_id } : {}),
            });
            return receipt
              ? { status: "verified", verdict: receipt.verdict }
              : { error: "invalid_or_unconfirmed_poll_receipt" };
          } catch (error) {
            return errorView(error);
          }
        })();
      const [balance_check, poll_check] = await Promise.all([balanceResult, pollResult]);
      return c.json({ balance_check, poll_check });
    },
  );
  jsonRoute(
    "POST",
    "/internal/v1/supplier-accounting-summaries",
    "catalog",
    z.strictObject({ account_ids: z.array(z.uuid()).min(1).max(SUPPLIER_BALANCE_QUERY_LIMIT) }),
    async (c, body) => c.json({ items: await connections.summaries(body.account_ids) }),
  );
  route("GET", "/internal/v1/upstream-accounts/:id/accounting-connections", "catalog", async (c) =>
    c.json({ items: await connections.list(parseUuid(c.req.param("id"), "id")) }),
  );
  route(
    "GET",
    "/internal/v1/upstream-accounts/:id/accounting-connections/:source/review",
    "catalog",
    async (c) => {
      const account = parseUuid(c.req.param("id"), "id");
      const source = parseBody(supplierAccountingId, c.req.param("source"));
      const offset = parseBody(supplierReceiptReviewOffset, c.req.query("offset"));
      const status = parseBody(supplierReceiptReviewStatus, c.req.query("status"));
      const items = await connections.reviewReceipts(
        account,
        source,
        offset,
        supplierReceiptReviewPageSize + 1,
        status,
      );
      const hasMore = items.length > supplierReceiptReviewPageSize;
      return c.json({
        items: items.slice(0, supplierReceiptReviewPageSize),
        next_offset: hasMore ? offset + supplierReceiptReviewPageSize : null,
      });
    },
  );
  jsonRoute(
    "POST",
    "/internal/v1/upstream-accounts/:id/accounting-connections/:source/review",
    "finance",
    z.strictObject({ decision: supplierReceiptDecisionSchema, actor: z.uuid() }),
    async (c, body) => {
      const account = parseUuid(c.req.param("id"), "id");
      const source = parseBody(supplierAccountingId, c.req.param("source"));
      const result = await inbox.decide(account, source, {
        ...body.decision,
        actor: body.actor,
      });
      if (result.status !== "decided")
        throw new GatewayError(
          result.status === "review_changed" ? 409 : 422,
          result.status,
          "Receipt review could not be applied",
        );
      return c.json(result);
    },
  );
  jsonRoute(
    "POST",
    "/internal/v1/upstream-accounts/:id/accounting-connections/:source/import",
    "finance",
    supplierReceiptImportSchema,
    async (c, body) => {
      const account_id = parseUuid(c.req.param("id"), "id");
      const source = parseBody(supplierAccountingId, c.req.param("source"));
      const result = await inbox.receiveBatch({ ...body, account_id, source });
      if (result.status === "source_changed")
        throw new GatewayError(
          409,
          "supplier_accounting_conflict",
          "The receipt import scope has changed",
        );
      return c.json(result);
    },
  );
  route("GET", "/internal/v1/supplier-accounting-webhooks/:id", "finance", async (c) => {
    const id = supplierAccountingId.safeParse(c.req.param("id"));
    if (!id.success) return c.notFound();
    const connection = await connections.webhook(id.data);
    return connection ? c.json(connection) : c.notFound();
  });
  jsonRoute(
    "PUT",
    "/internal/v1/supplier-accounting-connections/:id",
    "catalog",
    supplierAccountingWriteSchema,
    async (c, body) => {
      const id = supplierAccountingId.safeParse(c.req.param("id"));
      if (!id.success)
        throw new GatewayError(400, "validation_error", "Invalid connection identifier");
      if (body.poll && validateBaseUrl(body.poll.endpoint, false).protocol !== "https:")
        throw new GatewayError(400, "validation_error", "Accounting polling requires HTTPS");
      const result = await connections.publish(id.data, body, c.get("principal").id);
      if (result.status === "invalid_scope")
        throw new GatewayError(
          422,
          "invalid_connection_scope",
          "Connection must use its own account and channel",
        );
      if (result.status !== "published")
        throw new GatewayError(
          409,
          "supplier_accounting_conflict",
          "Connection revision or scope has changed",
        );
      return c.json({ id: id.data, revision: result.revision });
    },
  );
}
