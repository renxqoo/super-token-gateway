import { createReconciliationReceiptAdapter } from "@gateway/plugin-engine/operations";
import type { createLedgerEngine } from "@gateway/ledger";
import { createTransport, readBounded, validateBaseUrl } from "@gateway/runtime";

type Ledger = ReturnType<typeof createLedgerEngine>;
type Scope = { account_id: string; channel_id: string; currency: string };
type Connector = Scope & {
  endpoint: URL;
  token: string;
  queryParameter: string;
  timeoutMs: number;
  intervalMs: number;
  maxIntervalMs: number;
  readReceipt: ReturnType<typeof createReconciliationReceiptAdapter>;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function config(raw: string | undefined, env: Record<string, string | undefined>): Connector[] {
  if (!raw) return [];
  const items: unknown = JSON.parse(raw);
  if (!Array.isArray(items) || items.length > 128) throw Error("Invalid reconciliation connectors");
  const seen = new Set<string>();
  return items.map((item: unknown) => {
    if (
      !isRecord(item) ||
      typeof item.account_id !== "string" ||
      !uuid.test(item.account_id) ||
      typeof item.channel_id !== "string" ||
      !uuid.test(item.channel_id) ||
      typeof item.currency !== "string" ||
      !/^[A-Z]{3,8}$/.test(item.currency) ||
      typeof item.endpoint !== "string" ||
      typeof item.token_env !== "string" ||
      !/^[A-Z][A-Z0-9_]{0,127}$/.test(item.token_env)
    )
      throw Error("Invalid reconciliation connector scope or endpoint");
    const key = [item.account_id, item.channel_id, item.currency].join("/");
    if (seen.has(key)) throw Error("Duplicate reconciliation connector scope");
    seen.add(key);
    const token = env[item.token_env];
    if (!token || !/^[\x21-\x7E]{1,4096}$/.test(token))
      throw Error("Invalid reconciliation connector credential");
    const timeoutMs = item.timeout_ms ?? 2500;
    const intervalMs = item.interval_ms ?? 60_000;
    const maxIntervalMs =
      item.max_interval_ms ?? (typeof intervalMs === "number" ? Math.max(intervalMs, 900_000) : 0);
    const queryParameter = item.request_id_parameter ?? "request_id";
    if (
      typeof timeoutMs !== "number" ||
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 ||
      typeof intervalMs !== "number" ||
      !Number.isSafeInteger(intervalMs) ||
      intervalMs <= timeoutMs ||
      intervalMs > 2_147_483_647 ||
      typeof maxIntervalMs !== "number" ||
      !Number.isSafeInteger(maxIntervalMs) ||
      maxIntervalMs < intervalMs ||
      maxIntervalMs > 2_147_483_647 ||
      timeoutMs > 2_147_483_647 ||
      typeof queryParameter !== "string" ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(queryParameter)
    )
      throw Error("Invalid reconciliation connector scheduling");
    return {
      account_id: item.account_id,
      channel_id: item.channel_id,
      currency: item.currency,
      endpoint: validateBaseUrl(item.endpoint, false),
      token,
      queryParameter,
      timeoutMs,
      intervalMs,
      maxIntervalMs,
      readReceipt: createReconciliationReceiptAdapter(item),
    };
  });
}

export function createReconciliationPoller(
  ledger: Ledger,
  env: Record<string, string | undefined> = process.env,
) {
  const connectors = config(env.WORKER_RECONCILIATION_CONNECTORS, env);
  const transport = connectors.length ? createTransport() : null;
  let cursor = 0;

  return {
    async run(limit: number, stop: AbortSignal) {
      if (!transport) return { requested: 0, imported: 0 };
      let requested = 0;
      let imported = 0;
      for (let count = 0; count < Math.min(limit, connectors.length) && !stop.aborted; count++) {
        const connector = connectors[cursor]!;
        cursor = (cursor + 1) % connectors.length;
        const scope = {
          account_id: connector.account_id,
          channel_id: connector.channel_id,
          currency: connector.currency,
        };
        const attempt = await ledger.claimReconciliationPoll(
          scope,
          connector.intervalMs,
          connector.maxIntervalMs,
        );
        if (!attempt || stop.aborted) continue;
        const url = new URL(connector.endpoint);
        url.searchParams.set(connector.queryParameter, attempt.provider_request_id);
        const dispatchDeadline = performance.now() + connector.timeoutMs;
        const signal = AbortSignal.any([stop, AbortSignal.timeout(connector.timeoutMs)]);
        requested++;
        try {
          const response = await transport.fetch(
            url,
            {
              method: "GET",
              headers: { authorization: "Bearer " + connector.token },
              signal,
              dispatchDeadline,
              redirect: "manual",
            },
            false,
          );
          if (!response.ok) {
            await response.body?.cancel();
            continue;
          }
          const raw: unknown = JSON.parse(
            new TextDecoder().decode(await readBounded(response.body, 64 * 1024, signal)),
          );
          const receipt = connector.readReceipt(raw, {
            providerRequestId: attempt.provider_request_id,
            currency: scope.currency,
          });
          if (!receipt) continue;
          const result = await ledger.submitReconciliationReceipt({
            ...scope,
            ...attempt,
            ...receipt,
            actor: "provider-reconciliation-poll",
          });
          if (result.status === "accepted") imported++;
        } catch {
          if (stop.aborted) break;
        }
      }
      return { requested, imported };
    },

    close() {
      transport?.close();
    },
  };
}
