import {
  configuredReceiptReader,
  parseSupplierReceiptJson,
  readSupplierReceiptPage,
  supplierPollTokenEnvName,
} from "@gateway/plugin-engine/operations";
import type {
  createLedgerEngine,
  createSupplierAccountingRepository,
  createSupplierReceiptInbox,
} from "@gateway/ledger";
import {
  GatewayError,
  supplierAccountingWriteSchema,
  supplierReceiptBatchLimit,
} from "@gateway/contracts";
import { createTransport, fetchSupplierAccountingBody, validateBaseUrl } from "@gateway/runtime";

type Accounting = ReturnType<typeof createSupplierAccountingRepository>;
type Connection = Awaited<ReturnType<Accounting["polls"]>>[number];
type Ledger = ReturnType<typeof createLedgerEngine>;
type Inbox = Pick<ReturnType<typeof createSupplierReceiptInbox>, "receiveBatch" | "receivePolled">;

async function persistPage(
  inbox: Inbox,
  input: Parameters<Inbox["receiveBatch"]>[0] & {
    page: { previous: string | null; next: string | null };
  },
) {
  let imported = 0;
  for (let start = 0; start < Math.max(1, input.items.length); start += supplierReceiptBatchLimit) {
    const end = start + supplierReceiptBatchLimit;
    const result = await inbox.receiveBatch({
      ...input,
      items: input.items.slice(start, end),
      page: {
        previous: input.page.previous,
        next: end < input.items.length ? input.page.previous : input.page.next,
      },
    });
    imported += result.results?.filter((item) => item.status === "accepted").length ?? 0;
    if (result.status !== "received") return { error: result.status, imported };
  }
  return { error: null, imported };
}

function connectorFor(connection: Connection, env: Record<string, string | undefined>) {
  const { id: _id, revision: _revision, ...body } = connection;
  const parsed = supplierAccountingWriteSchema.safeParse({ ...body, expected_revision: 0 });
  if (!parsed.success || !parsed.data.poll) return { error: "invalid_poll_configuration" } as const;
  const settings = parsed.data.poll;
  let endpoint: URL;
  try {
    endpoint = validateBaseUrl(settings.endpoint, false);
  } catch {
    return { error: "invalid_poll_endpoint" } as const;
  }
  if (endpoint.protocol !== "https:") return { error: "invalid_poll_endpoint" } as const;
  const token =
    env[supplierPollTokenEnvName(settings.credential, connection.channel_id, endpoint.origin)];
  if (!token || !/^[\x21-\x7e]{1,4096}$/.test(token))
    return { error: "poll_credential_missing" } as const;
  return {
    endpoint,
    token,
    settings,
    readReceipt: configuredReceiptReader(settings.receipt),
  };
}

export function createReconciliationPoller(
  ledger: Ledger,
  accounting: Pick<Accounting, "polls" | "claimPollPage" | "recordPoll">,
  inbox: Inbox,
  env: Record<string, string | undefined> = process.env,
  transportOverride?: Parameters<typeof fetchSupplierAccountingBody>[0],
) {
  let transport: ReturnType<typeof createTransport> | undefined;
  let cursor = 0;

  return {
    async run(limit: number, stop: AbortSignal) {
      if (stop.aborted) return { requested: 0, imported: 0 };
      const connections = await accounting.polls();
      let requested = 0;
      let imported = 0;
      const queue = connections.map((_, index) => (cursor + index) % connections.length);
      const seen = new Set<string>();
      for (let count = 0; count < limit && count < queue.length && !stop.aborted; count++) {
        const index = queue[count]!;
        const connection = connections[index]!;
        cursor = (index + 1) % connections.length;
        const record = (error: string | null) =>
          accounting.recordPoll(connection.id, connection.revision, error ? "FAILED" : "OK", error);
        const connector = connectorFor(connection, env);
        if ("error" in connector) {
          await record(connector.error);
          continue;
        }
        const { endpoint, token, settings, readReceipt } = connector;
        const scope = {
          account_id: connection.account_id,
          channel_id: connection.channel_id,
          currency: settings.currency,
        };
        const page = settings.page
          ? await accounting.claimPollPage(connection.id, connection.revision, settings.interval_ms)
          : undefined;
        const attempt = !settings.page
          ? await ledger.claimReconciliationPoll(
              { ...scope, notification_source: connection.id },
              settings.interval_ms,
              settings.max_interval_ms ?? Math.max(settings.interval_ms, 900_000),
            )
          : null;
        if ((!page && !attempt) || stop.aborted) continue;
        if (attempt) {
          if (seen.has(attempt.attempt_id)) continue;
          seen.add(attempt.attempt_id);
        }
        const url = new URL(endpoint);
        if (page && page.cursor !== null && settings.page)
          url.searchParams.set(settings.page.cursor_parameter, page.cursor);
        if (attempt)
          url.searchParams.set(settings.request_id_parameter, attempt.provider_request_id);
        requested++;
        const client = transportOverride ?? (transport ??= createTransport());
        try {
          const body = await fetchSupplierAccountingBody(
            client,
            url,
            token,
            settings.timeout_ms,
            stop,
            page ? "page" : "receipt",
          );
          const raw = parseSupplierReceiptJson(body);
          if (page && settings.page) {
            const result = readSupplierReceiptPage(raw, settings.page);
            const receipts = result?.items.map((item) =>
              readReceipt(item, { currency: scope.currency }),
            );
            if (!result || !receipts || !receipts.every((item) => item?.verdict === "FINAL")) {
              await record("invalid_poll_page");
              continue;
            }
            const applied = await persistPage(inbox, {
              ...scope,
              source: connection.id,
              revision: connection.revision,
              items: receipts.flatMap((item) => (item?.verdict === "FINAL" ? [item] : [])),
              page: { previous: page.cursor, next: result.cursor ?? page.cursor },
            });
            imported += applied.imported;
            await record(applied.error);
          } else if (attempt) {
            const receipt = readReceipt(raw, {
              providerRequestId: attempt.provider_request_id,
              currency: scope.currency,
            });
            if (!receipt) {
              await record("invalid_or_unconfirmed_poll_receipt");
              continue;
            }
            const result = await inbox.receivePolled(
              {
                ...scope,
                ...receipt,
                source: connection.id,
                revision: connection.revision,
                actor: "provider-reconciliation-poll",
              },
              attempt,
            );
            if (result.status === "accepted") imported++;
            if (
              result.status === "accepted" ||
              result.status === "replayed" ||
              result.status === "matched_terminal"
            )
              queue.push(index);
            await record(
              result.status === "accepted" ||
                result.status === "replayed" ||
                result.status === "matched_terminal"
                ? null
                : result.status,
            );
          }
        } catch (error) {
          if (stop.aborted) break;
          await record(error instanceof GatewayError ? error.code : "poll_request_failed");
        }
      }
      return { requested, imported };
    },

    close() {
      transport?.close();
    },
  };
}
