import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import type { Pricing } from "@gateway/kernel";
import { SSEParser, type SSEEvent } from "@gateway/ai";
import cancellations from "../fixtures/provider-billing/cancellations.json";
import conversations from "../fixtures/provider-billing/conversations.json";
import { waitFor } from "./adversarial-billing-fixture.ts";
import {
  db,
  internalCall,
  makeConfig,
  publishPlugins,
  registerGatewayFixture,
} from "./gateway-fixture.ts";

registerGatewayFixture();

const cases = [
  {
    provider: "deepseek",
    customerCurrency: "USD",
    interruptedCustomerAtoms: null,
    interruptedSupplierAtoms: null,
    uncached: "126",
    cached: "0",
    output: "422",
    reasoning: "102",
    customerAtoms: "272100000000000",
    supplierAtoms: "1814000000000000",
  },
  {
    provider: "minimax",
    customerCurrency: "CNY",
    interruptedCustomerAtoms: "451000000000000",
    interruptedSupplierAtoms: "451000000000000",
    uncached: "42",
    cached: "256",
    output: "371",
    reasoning: "49",
    customerAtoms: "1551600000000000",
    supplierAtoms: "1551600000000000",
  },
] as const;

type BillingCase = (typeof cases)[number];
type Scenario = "complete" | "before_headers" | "mid_output";

async function withRecordedProvider(
  expected: BillingCase,
  scenario: Scenario,
  respond: (request: Request) => Response | Promise<Response>,
  run: (options: {
    runtime: ReturnType<typeof createGatewayRuntime>;
    key: string;
    publicModel: string;
    requests: { path: string; body: unknown }[];
  }) => Promise<void>,
  expectedDispatches = 1,
) {
  const fixture = conversations[expected.provider];
  const requests: { path: string; body: unknown }[] = [];
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      requests.push({ path: new URL(request.url).pathname, body: await request.json() });
      return respond(request);
    },
  });
  const runtime = createGatewayRuntime({
    config: makeConfig({ streamEstimatedSettlement: scenario !== "complete" }),
    db,
  });
  try {
    await runtime.start();
    const put = async (path: string, body: object) => {
      const result = await internalCall(runtime.internalApp, "PUT", "/internal/v1/" + path, body);
      expect(result.status, JSON.stringify(result.data.error)).toBe(200);
      return result.data;
    };
    const profile = "recorded-" + expected.provider + "-" + scenario;
    const plugin = await put("plugins", {
      name: profile,
      version: "1.0.0",
      capability: "PROVIDER",
      kind: "DECLARATIVE",
      provider_config: {
        base_dialect: "openai_chat",
        usage_dialect: "openai",
        stream_framing: "sse",
        auth: { scheme: "bearer" },
        include_stream_usage_option: true,
        reasoning_field: "reasoning_content",
        endpoints: { chat: { path: fixture.path } },
        ...(expected.provider === "deepseek"
          ? {
              request_transforms: [
                {
                  op: "rename",
                  from: "max_completion_tokens",
                  to: "max_tokens",
                  overwrite: false,
                },
                { op: "drop", path: "max_completion_tokens" },
              ],
              usage_cache_partition: {
                hit_field: "prompt_cache_hit_tokens",
                miss_field: "prompt_cache_miss_tokens",
              },
            }
          : {}),
      },
    });
    await publishPlugins(runtime, [[plugin.id]]);
    const account = await put("billing-accounts", {
      name: profile,
      currency: expected.customerCurrency,
    });
    const supplier = await put("upstream-accounts", { name: profile });
    const balance = "10000000000000000000";
    await runtime.ledger.creditWallet({
      billing_account_id: String(account.id),
      currency: expected.customerCurrency,
      amount_atoms: balance,
      external_ref: profile,
      kind: "CASH",
    });
    await runtime.ledger.rechargeSupplier({
      account_id: String(supplier.id),
      currency: "CNY",
      amount_atoms: balance,
      external_ref: profile,
    });
    const prices = await Promise.all(
      (
        [
          ["CUSTOMER", expected.customerCurrency, fixture.customer_rates],
          ["SUPPLIER", "CNY", fixture.supplier_rates],
        ] as const
      ).map(([side, currency, rates]) =>
        runtime.catalog.createPriceVersion({
          side,
          currency,
          rates: rates satisfies Pricing["rates"],
          ceilings: {
            input_tokens: "1000",
            cached_input_tokens: "1000",
            output_tokens: "512",
            ...("cache_write_tokens" in rates && { cache_write_tokens: "1000" }),
          },
        }),
      ),
    );
    const channel = await put("channels", {
      account_id: supplier.id,
      name: profile,
      adapter_version_id: plugin.id,
      base_url: upstream.url.origin,
      api_key: "fixture-provider-key",
    });
    expect(channel.adapter_version_id).toBe(plugin.id);
    const publicModel =
      scenario === "complete" ? fixture.request.model : fixture.request.model + "-" + scenario;
    await put("models", {
      name: publicModel,
      operations: ["chat"],
      max_output_tokens: 512,
    });
    await put("routes", {
      channel_id: channel.id,
      model_name: publicModel,
      upstream_model: fixture.upstream_request.model,
      operation_allowlist: ["chat"],
      billing_price_id: prices[0]!.id,
      cost_version_id: prices[1]!.id,
    });
    const { key } = await put("api-keys", { name: profile, billing_account_id: account.id });
    await run({ runtime, key: String(key), publicModel, requests });
    expect(requests).toEqual(
      Array.from({ length: expectedDispatches }, () => ({
        path: fixture.path,
        body: { ...fixture.upstream_request, messages: conversations.messages },
      })),
    );
  } finally {
    await upstream.stop(true);
    await runtime.close();
  }
}

function requestInit(
  expected: BillingCase,
  key: string,
  publicModel: string,
  idempotencyKey: string,
  signal?: AbortSignal,
): RequestInit {
  return {
    method: "POST",
    headers: {
      authorization: "Bearer " + key,
      "content-type": "application/json",
      "idempotency-key": idempotencyKey,
    },
    body: JSON.stringify({
      ...conversations[expected.provider].request,
      model: publicModel,
      messages: conversations.messages,
    }),
    ...(signal ? { signal } : {}),
  };
}

async function readCapture(provider: BillingCase["provider"], suffix = "") {
  return Bun.file(
    new URL(`../fixtures/provider-billing/${provider}${suffix}.sse`, import.meta.url),
  ).bytes();
}

function expectRecordedFrames(actual: readonly SSEEvent[], expected: readonly SSEEvent[]) {
  expect(actual).toHaveLength(expected.length);
  for (const [index, { event, data, id, wire }] of actual.entries()) {
    expect({ event, data, id, wire }, `Recorded frame ${index}`).toEqual({
      event: expected[index]!.event,
      data: expected[index]!.data,
      id: expected[index]!.id,
      wire: expected[index]!.wire,
    });
  }
}

for (const expected of cases) {
  test(`symptom: fragmented ${expected.provider} recordings change the bill or expose DONE before settlement`, async () => {
    const wire = Buffer.from(await readCapture(expected.provider));
    const usageMarker = wire.lastIndexOf('"usage":{');
    const finishMarker = wire.lastIndexOf('"finish_reason":"stop"');
    expect(finishMarker).toBeGreaterThan(0);
    expect(usageMarker).toBeGreaterThan(finishMarker);
    const terminalFrame = wire.lastIndexOf("data: ", finishMarker);
    const multibyte = wire.findIndex((byte) => byte >= 0xc2);
    const doneMarker = wire.lastIndexOf("[DONE]");
    expect(multibyte).toBeGreaterThan(0);
    expect(terminalFrame).toBeGreaterThan(multibyte + 1);
    expect(doneMarker).toBeGreaterThan(usageMarker);
    const partitions = [
      [wire.length],
      [multibyte + 1, terminalFrame, usageMarker + 3, doneMarker + 3, wire.length],
      [
        ...new Set([
          2,
          terminalFrame,
          ...Array.from({ length: 20 }, (_, index) => usageMarker + index),
          doneMarker + 1,
          wire.length,
        ]),
      ],
    ];
    const recordedFrames = new SSEParser().feed(wire, true);
    const prefix = new SSEParser().feed(wire.subarray(0, terminalFrame), true);
    expect(prefix.length).toBeGreaterThan(0);
    let cuts: number[] = [];
    let tail = Promise.withResolvers<void>();
    await withRecordedProvider(
      expected,
      "complete",
      () => {
        const permitted = tail.promise;
        const layout = cuts;
        let cursor = 0;
        let index = 0;
        return new Response(
          new ReadableStream<Uint8Array>({
            async pull(controller) {
              if (cursor === terminalFrame) await permitted;
              const end = layout[index++];
              if (end === undefined) controller.close();
              else {
                controller.enqueue(wire.subarray(cursor, end));
                cursor = end;
              }
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
      async ({ runtime, key, publicModel }) => {
        const commitTerminal = runtime.ledger.commitTerminal;
        for (const [index, layout] of partitions.entries()) {
          cuts = layout;
          tail = Promise.withResolvers<void>();
          const gated = cuts.includes(terminalFrame);
          const commitStarted = Promise.withResolvers<void>();
          const allowCommit = Promise.withResolvers<void>();
          if (!gated) tail.resolve();
          else
            runtime.ledger.commitTerminal = async (input) => {
              commitStarted.resolve();
              await allowCommit.promise;
              return commitTerminal(input);
            };
          let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
          let next: ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]> | undefined;
          try {
            const res = await runtime.fetchPublic(
              new Request(
                "http://gateway.test/v1/chat/completions",
                requestInit(
                  expected,
                  key,
                  publicModel,
                  crypto.randomUUID(),
                  AbortSignal.timeout(10_000),
                ),
              ),
            );
            expect(res.status).toBe(200);
            reader = res.body!.getReader();
            const requestId = res.headers.get("x-request-id")!;
            expect(requestId).toBeTruthy();
            const parser = new SSEParser();
            const received: typeof recordedFrames = [];
            const receivedBytes: Uint8Array[] = [];
            let terminalCount = 0;
            let prefixChecked = !gated;
            while (true) {
              const { done, value } = await (next ?? reader.read());
              next = undefined;
              if (done) break;
              receivedBytes.push(value);
              const frames = parser.feed(value);
              received.push(...frames);
              if (!prefixChecked && received.length >= prefix.length) {
                expectRecordedFrames(received, prefix);
                expect(await runtime.queries.getRequestBilling(requestId)).toMatchObject({
                  hold: { state: "HELD" },
                  charge: null,
                });
                prefixChecked = true;
                tail.resolve();
                const waiting = reader.read();
                next = waiting;
                await Promise.race([
                  commitStarted.promise,
                  waiting.then(() => {
                    throw new Error("A successful tail advanced before the ledger was called");
                  }),
                ]);
                expect(await runtime.queries.getRequestBilling(requestId)).toMatchObject({
                  hold: { state: "HELD" },
                  charge: null,
                });
                const pending = Symbol("settlement pending");
                expect(await Promise.race([waiting, pending])).toBe(pending);
                allowCommit.resolve();
              }
              for (const frame of frames) {
                if (frame.data !== "[DONE]") continue;
                terminalCount++;
                const bill = await runtime.queries.getRequestBilling(requestId);
                expect(bill).toMatchObject({
                  hold: { state: "SETTLED" },
                  charge: {
                    outcome: "SETTLED",
                    currency: expected.customerCurrency,
                    supplierCurrency: "CNY",
                    customerAtoms: expected.customerAtoms,
                    supplierCostAtoms: expected.supplierAtoms,
                  },
                });
                expect(bill.charge?.usage).toEqual({
                  input_tokens: expected.uncached,
                  cached_input_tokens: expected.cached,
                  output_tokens: expected.output,
                  reasoning_tokens: expected.reasoning,
                });
                const [wallet] = await db`SELECT reserved_atoms::text, spent_atoms::text
                  FROM public.wallets WHERE id = ${bill.hold!.walletId}`;
                expect(wallet).toEqual({
                  reserved_atoms: "0",
                  spent_atoms: String(BigInt(expected.customerAtoms) * BigInt(index + 1)),
                });
              }
            }
            expect(prefixChecked).toBe(true);
            expect(terminalCount).toBe(1);
            expectRecordedFrames(received, recordedFrames);
            expect(
              Buffer.concat(receivedBytes).equals(wire),
              `${expected.provider} partition ${index}`,
            ).toBe(true);
          } finally {
            tail.resolve();
            allowCommit.resolve();
            runtime.ledger.commitTerminal = commitTerminal;
            if (reader) {
              await reader.cancel();
              reader.releaseLock();
            }
          }
        }
      },
      partitions.length,
    );
  });

  for (const scenario of ["before_headers", "mid_output"] as const) {
    test(`replays ${expected.provider} cancellation at ${scenario} and preserves one billing decision`, async () => {
      const record = cancellations[expected.provider];
      const wire =
        scenario === "mid_output" ? await readCapture(expected.provider, "-cancelled") : undefined;
      const parsed = wire ? new SSEParser().feed(wire, true) : [];
      expect(parsed).toHaveLength(wire ? record.mid_output.frame_count : 0);
      for (const frame of parsed) {
        const data = JSON.parse(frame.data);
        expect(data.usage ?? null).toBeNull();
        expect(
          data.choices.every(({ finish_reason }: { finish_reason?: string }) => !finish_reason),
        ).toBe(true);
      }
      const terminated = Promise.withResolvers<void>();
      let upstreamClosed = false;
      function markUpstreamClosed() {
        upstreamClosed = true;
        terminated.resolve();
      }
      await withRecordedProvider(
        expected,
        scenario,
        async (request) => {
          if (!wire) {
            request.signal.addEventListener("abort", markUpstreamClosed, { once: true });
            await terminated.promise;
            return new Response(null, { status: 502 });
          }
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(wire);
              },
              cancel: markUpstreamClosed,
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        },
        async ({ runtime, key, publicModel, requests }) => {
          const aborter = new AbortController();
          const signal = AbortSignal.any([aborter.signal, AbortSignal.timeout(5_000)]);
          const listener = Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch: (req, server) =>
              runtime.fetchPublic(req, { getPeerAddress: () => server.requestIP(req)?.address }),
          });
          const url = new URL("/v1/chat/completions", listener.url);
          const idempotencyKey = crypto.randomUUID();
          try {
            const pending = fetch(
              url,
              requestInit(expected, key, publicModel, idempotencyKey, signal),
            ).catch((error: Error) => error.name);
            await waitFor(async () => requests.length === 1);
            if (wire) {
              const response = await pending;
              expect(response).toBeInstanceOf(Response);
              if (!(response instanceof Response) || !response.body)
                throw new Error("Missing stream");
              expect(response.status).toBe(200);
              const parser = new SSEParser();
              const reader = response.body.getReader();
              try {
                const received = [];
                while (received.length < parsed.length) {
                  const { done, value } = await reader.read();
                  if (done) throw new Error("Gateway ended before the recorded prefix");
                  received.push(...parser.feed(value));
                }
                const withAlias = parsed.map(({ data }) => {
                  const body = JSON.parse(data);
                  if (typeof body.model === "string") body.model = publicModel;
                  return body;
                });
                expect(received.map(({ data }) => JSON.parse(data))).toEqual(withAlias);
              } finally {
                aborter.abort();
                reader.releaseLock();
              }
            } else {
              aborter.abort();
              expect(await pending).toBe("AbortError");
            }
            await waitFor(async () => upstreamClosed && runtime.lifecycle.size === 0);
            const replay = await fetch(
              url,
              requestInit(expected, key, publicModel, idempotencyKey, AbortSignal.timeout(5_000)),
            );
            expect(replay.status).toBe(409);
            expect(await replay.json()).toMatchObject({ error: { code: "idempotency_replayed" } });
            const bill = await runtime.queries.getRequestBilling(
              replay.headers.get("x-request-id")!,
            );
            expect(requests).toHaveLength(1);
            const pendingEvidence = wire && expected.interruptedCustomerAtoms === null;
            if (pendingEvidence) {
              expect(bill).toMatchObject({
                hold: {
                  state: "UNKNOWN",
                  supplierHolds: [
                    { state: "UNKNOWN", usage_authorization: { cache_evidence: "required" } },
                  ],
                },
                charge: null,
              });
              expect(BigInt(bill.hold!.heldAtoms)).toBeGreaterThan(0n);
            } else if (wire) {
              const charge = record.mid_output.gateway_charge;
              expect(bill).toMatchObject({
                hold: { state: "SETTLED", supplierHolds: [{ state: "SETTLED" }] },
                charge: {
                  outcome: "SETTLED",
                  customerAtoms: expected.interruptedCustomerAtoms,
                  supplierCostAtoms: expected.interruptedSupplierAtoms,
                  currency: charge.currency,
                  supplierCurrency: charge.supplier_currency,
                },
              });
              expect(bill.charge?.usage).toEqual({
                input_tokens: "103",
                output_tokens: charge.usage.output_tokens,
              });
            } else {
              expect(bill).toMatchObject({
                hold: {
                  state: "UNKNOWN",
                  deliveryReview: { reason: "NO_OUTPUT" },
                  supplierHolds: [{ state: "UNKNOWN" }],
                },
                charge: null,
              });
              const [frozen] =
                await db`SELECT reserved_atoms::text,spent_atoms::text FROM public.wallets WHERE id=${bill.hold!.walletId}`;
              expect(BigInt(bill.hold!.heldAtoms)).toBeGreaterThan(0n);
              expect(frozen).toEqual({ reserved_atoms: bill.hold!.heldAtoms, spent_atoms: "0" });
              await runtime.ledger.resolveRequest({
                request_id: bill.hold!.requestId,
                action: "RELEASE",
                actor: "finance",
                reason: "no delivery in recorded exchange",
                ...(expected.provider === "deepseek" && {
                  operation_id: crypto.randomUUID(),
                  expected_sequence: bill.hold!.meteringSequence,
                  evidence_ref: bill.hold!.requestId,
                  scope: "CUSTOMER" as const,
                }),
              });
              expect(await runtime.queries.getRequestBilling(bill.hold!.requestId)).toMatchObject({
                hold: { state: "RELEASED", supplierHolds: [{ state: "UNKNOWN" }] },
                charge: null,
              });
            }
            const [charges] = await db`SELECT count(*)::int AS count FROM public.billing_charges
              WHERE request_id = ${bill.hold!.requestId}`;
            expect(charges?.count).toBe(wire && !pendingEvidence ? 1 : 0);
            const [wallet] = await db`SELECT reserved_atoms::text, spent_atoms::text
              FROM public.wallets WHERE id = ${bill.hold!.walletId}`;
            expect(wallet).toEqual({
              reserved_atoms: pendingEvidence ? bill.hold!.heldAtoms : "0",
              spent_atoms: wire ? (expected.interruptedCustomerAtoms ?? "0") : "0",
            });
            expect(await runtime.ledger.auditConservation()).toMatchObject({
              ok: true,
              open_holds: 0,
            });
          } finally {
            aborter.abort();
            terminated.resolve();
            await listener.stop(true);
          }
        },
      );
    });
  }
}
