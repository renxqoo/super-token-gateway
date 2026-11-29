import { until, verify } from "./verify-production-checks.ts";
import { createGatewayRuntime } from "../apps/gateway/src/app.ts";
import type { GatewayConfig } from "../apps/gateway/src/config.ts";
import type { createWorkerRunner } from "../apps/worker/src/runner.ts";

export function cancellationUpstream() {
  const calls = new Map<string, { dispatches: number; cancellations: number }>();
  const respond = async (request: Request) => {
    const { messages, stream } = (await request.json()) as {
      messages: { content: string }[];
      stream?: boolean;
    };
    const label = messages[0]?.content;
    if (!stream || !label?.startsWith("ha-cancel-")) return;
    const call = calls.get(label) ?? { dispatches: 0, cancellations: 0 };
    call.dispatches++;
    calls.set(label, call);
    const chunk = {
      id: label,
      object: "chat.completion.chunk",
      model: "upstream",
      choices: [{ index: 0, delta: { content: label }, finish_reason: null }],
    };
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\n`));
        },
        cancel() {
          call.cancellations++;
        },
      }),
      { headers: { "content-type": "text/event-stream", "x-provider-request-id": label } },
    );
  };
  return { calls, respond };
}

type Gateway = { url: string; active: () => number };
type Receipt = {
  request_id: string;
  attempt_id: string;
  provider_request_id: string;
  account_id: string;
  channel_id: string;
  currency: "USD";
  evidence_ref: string;
  verdict: "FINAL";
  supplier_cost_atoms: string;
  customer_usage: { input_tokens: string; output_tokens: string };
};

function productionCancellation({
  gateways,
  key,
  calls,
  gatewayHits,
  submit,
  reconcile,
}: {
  gateways: [Gateway, Gateway];
  key: string;
  calls: ReturnType<typeof cancellationUpstream>["calls"];
  gatewayHits: Map<string, number>;
  submit: (receipts: Receipt[]) => Promise<{ status: string }[]>;
  reconcile: () => Promise<void>;
}) {
  const count = 12;
  return async (fault: "postgres" | "redis") => {
    const api = (node: Gateway, label: string, signal: AbortSignal) =>
      fetch(new URL("/v1/chat/completions", node.url), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${key}`,
          "idempotency-key": label,
        },
        body: JSON.stringify({
          model: "drill-model",
          messages: [{ role: "user", content: label }],
          max_tokens: 8,
          stream: true,
        }),
        signal,
      });
    const active = Array.from({ length: count }, (_, index) => ({
      label: `ha-cancel-${fault}-${index}`,
      first: gateways[index % 2]!,
      peer: gateways[(index + 1) % 2]!,
      abort: new AbortController(),
      id: "",
    }));
    const replay = async (phase: "held" | "outage" | "final") =>
      Promise.all(
        active.map(async ({ label, peer, id }) => {
          const response = await api(
            peer,
            label,
            AbortSignal.timeout(phase === "outage" ? 15000 : 4000),
          );
          if (response.ok) {
            await response.body?.cancel();
            throw new Error(`${fault}: ${phase} replay dispatched ${label}`);
          }
          const error = (await response.json()) as { error?: { code?: string } };
          if (phase === "outage" && response.status === 503) return 503;
          const code = phase === "held" ? "idempotency_in_progress" : "idempotency_replayed";
          verify(
            response.status === 409 &&
              response.headers.get("x-request-id") === id &&
              (phase === "outage"
                ? ["idempotency_in_progress", "idempotency_replayed"].includes(
                    error.error?.code ?? "",
                  )
                : error.error?.code === code),
            `${fault}: ${phase} replay for ${label} returned ${response.status} ${error.error?.code}`,
          );
          return 409;
        }),
      );
    const cancel = () => {
      for (const item of active) item.abort.abort();
    };
    const dispatchedOnce = () => active.every(({ label }) => calls.get(label)?.dispatches === 1);
    try {
      await Promise.all(
        active.map(async (item) => {
          const response = await api(
            item.first,
            item.label,
            AbortSignal.any([item.abort.signal, AbortSignal.timeout(25_000)]),
          );
          item.id = response.headers.get("x-request-id") ?? "";
          verify(
            response.status === 200 && item.id,
            `${fault}: stream did not dispatch ${item.label}`,
          );
          const reader = response.body!.getReader();
          const decoder = new TextDecoder();
          let seen = "";
          try {
            while (!seen.includes(`"content":"${item.label}"`)) {
              const chunk = await reader.read();
              verify(!chunk.done, `${fault}: stream ended before ${item.label}`);
              seen += decoder.decode(chunk.value, { stream: true });
            }
          } finally {
            reader.releaseLock();
          }
        }),
      );
      verify(new Set(active.map(({ id }) => id)).size === count, "Gateway reused a request ID");
      verify(dispatchedOnce(), `${fault}: missing or duplicate initial provider calls`);
      await replay("held");
    } catch (error) {
      cancel();
      throw error;
    }

    return {
      cancel,
      replayDuringOutage: () => replay("outage"),
      waitForOutageRequests: () =>
        until(
          async () =>
            active.every(
              ({ label }) => gatewayHits.get(label) === 3 && calls.get(label)?.cancellations === 1,
            )
              ? true
              : undefined,
          `${fault}: all replays arrived and provider streams closed during the outage`,
          5000,
        ),
      async verifyRecovered(db: Bun.SQL, outage: number[]) {
        await until(async () => {
          const status = await Promise.all(
            gateways.map(async ({ url }) => {
              const res = await fetch(new URL("/readyz", url), {
                signal: AbortSignal.timeout(1000),
              });
              await res.body?.cancel();
              return res.status;
            }),
          );
          return status.every((value) => value === 200) ? true : undefined;
        }, `${fault}: both public listeners to recover before retrying`);
        await until(
          async () =>
            gateways.every(({ active }) => active() === 0) &&
            active.every(({ label }) => calls.get(label)?.cancellations === 1)
              ? true
              : undefined,
          `${fault}: cancelled upstream streams and both Gateway runtimes to drain`,
        );
        const ids = active.map(({ id }) => id);
        const select = () => db<
          {
            request_id: string;
            state: string;
            supplier_holds: {
              attempt_id: string;
              provider_request_id: string;
              account_id: string;
              channel_id: string;
            }[];
            outcome: string | null;
            customer_atoms: string | null;
            supplier_cost_atoms: string | null;
          }[]
        >`
          SELECT h.request_id, h.state, h.supplier_holds,
                 c.outcome, c.customer_atoms::text, c.supplier_cost_atoms::text
          FROM public.billing_holds h
          LEFT JOIN public.billing_charges c USING (request_id)
          WHERE h.request_id = ANY(${ids}::uuid[])
        `;
        const unknown = await until(async () => {
          const rows = await select();
          if (rows.length !== count) return;
          verify(
            rows.every(({ outcome }) => outcome === null),
            `${fault}: charged without a receipt`,
          );
          return rows.every(({ state }) => state === "UNKNOWN") ? rows : undefined;
        }, `${fault}: every uncertain hold to enter reconciliation`);
        await replay("final");
        const receipts = unknown.map((row): Receipt => {
          verify(row.supplier_holds.length === 1, `${fault}: duplicated supplier attempt`);
          const attempt = row.supplier_holds[0]!;
          const label = active.find(({ id }) => id === row.request_id)!.label;
          verify(attempt.provider_request_id === label, `${fault}: supplier request ID was lost`);
          return {
            request_id: row.request_id,
            attempt_id: attempt.attempt_id,
            provider_request_id: label,
            account_id: attempt.account_id,
            channel_id: attempt.channel_id,
            currency: "USD",
            evidence_ref: `${label}-verified-fixture-receipt`,
            verdict: "FINAL",
            supplier_cost_atoms: "13",
            customer_usage: { input_tokens: "2", output_tokens: "3" },
          };
        });
        const accepted = await submit(receipts);
        verify(
          accepted.length === count && accepted.every(({ status }) => status === "accepted"),
          `${fault}: not all cancellation receipts were recorded: ${JSON.stringify(accepted)}`,
        );
        await reconcile();
        await until(async () => {
          const rows = await select();
          return rows.length === count &&
            rows.every(
              (row) =>
                row.state === "SETTLED" &&
                row.outcome === "UNKNOWN_RESOLVED" &&
                row.customer_atoms === "13" &&
                row.supplier_cost_atoms === "13",
            )
            ? true
            : undefined;
        }, `${fault}: one exact terminal charge per cancellation receipt`);
        await replay("final");
        verify(dispatchedOnce(), `${fault}: replays sent extra provider HTTP requests`);
        verify(
          active.every(({ label }) => gatewayHits.get(label) === 5),
          `${fault}: expected one initial request and four peer replays per idempotency key`,
        );
        return {
          cancelled_streams: count,
          replayed_during_outage: outage.filter((status) => status === 409).length,
          refused_during_outage: outage.filter((status) => status === 503).length,
          upstream_dispatches: count,
          reconciled_charges: count,
          customer_atoms: String(13 * count),
          supplier_atoms: String(13 * count),
          open_holds: 0,
        };
      },
    };
  };
}

export async function startCancellation(
  gateway: ReturnType<typeof createGatewayRuntime>,
  config: GatewayConfig,
  key: Record<string, unknown>,
  mock: ReturnType<typeof cancellationUpstream>,
  admin: (
    role: "finance",
    path: string,
    method: "POST",
    body: unknown,
  ) => Promise<Record<string, unknown>>,
  workers: ReturnType<typeof createWorkerRunner>[],
) {
  const peer = createGatewayRuntime({ config });
  const listeners: Bun.Server<undefined>[] = [];
  const gatewayHits = new Map<string, number>();
  const listen = (node: ReturnType<typeof createGatewayRuntime>) => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request, server) {
        const label = request.headers.get("idempotency-key");
        if (label) gatewayHits.set(label, (gatewayHits.get(label) ?? 0) + 1);
        return node.fetchPublic(request, {
          getPeerAddress: () => server.requestIP(request)?.address,
        });
      },
    });
    listeners.push(server);
    return { url: server.url.href, active: () => node.lifecycle.size };
  };
  const close = async () => {
    await Promise.allSettled(listeners.map((listener) => listener.stop(true)));
    await peer.close().catch(() => undefined);
  };
  try {
    await peer.start();
    return {
      close,
      begin: productionCancellation({
        gateways: [listen(gateway), listen(peer)],
        key: String(key.key),
        calls: mock.calls,
        gatewayHits,
        submit: async (receipts) =>
          (await admin("finance", "reconciliation/receipts", "POST", { receipts })).results as {
            status: string;
          }[],
        reconcile: async () => {
          const leader = workers.find((worker) => worker.isLeader());
          verify(leader, "Expected one Worker leader to reconcile cancellations");
          await leader.runOnce(false);
        },
      }),
    };
  } catch (error) {
    await close();
    throw error;
  }
}
