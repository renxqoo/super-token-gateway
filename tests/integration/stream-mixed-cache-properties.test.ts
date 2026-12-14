import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { waitFor } from "./adversarial-billing-fixture.ts";
import {
  db,
  fakeUpstream,
  makeConfig,
  registerRoutingFixture,
  setup,
} from "./smart-routing-fixture.ts";

registerRoutingFixture();

const rate = (value: number) => ({ numerator: String(value), denominator: "1" });

test.each(
  ["JSON", "SSE"].flatMap((transport) =>
    [5, 16, undefined].map((misses) => ({ transport, misses })),
  ),
)(
  "symptom: DeepSeek total and output without prompt_tokens misprice cached input ($transport, misses=$misses)",
  async ({ transport, misses }) => {
    const stream = transport === "SSE";
    const usage = { total_tokens: 19, completion_tokens: 3, prompt_cache_miss_tokens: misses };
    const message = { role: "assistant", content: "OK" };
    const choice = { index: 0, finish_reason: "stop" };
    const upstream = fakeUpstream(
      "deepseek-partition",
      stream
        ? {
            streamFrames:
              [{ choices: [{ ...choice, delta: message }] }, { choices: [], usage }]
                .map((frame) => `data: ${JSON.stringify(frame)}\n\n`)
                .join("") + "data: [DONE]\n\n",
          }
        : { unaryBody: { choices: [{ ...choice, message }], usage } },
    );
    const runtime = createGatewayRuntime({
      config: makeConfig({ streamEstimatedSettlement: misses === undefined }),
      db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const card = (input: number, output: number) => ({
        rates: {
          input_tokens: rate(input),
          cached_input_tokens: rate(1),
          output_tokens: rate(output),
        },
        ceilings: { input_tokens: "100", cached_input_tokens: "100", output_tokens: "100" },
      });
      const fixture = await setup(runtime, [upstream], {
        adapterVersionId: builtinAdapterVersionId("deepseek"),
        prices: { customer: card(7, 13), supplier: card(3, 4) },
      });
      const response = await fixture.chat(stream);
      const wire = await response.text();
      if (misses === undefined) {
        const request_id = response.headers.get("x-request-id")!;
        if (stream) {
          await waitFor(
            async () =>
              (await runtime.queries.getRequestBilling(request_id)).hold?.deliveryWrite
                ?.write_result === "completed",
          );
        }
        const pending = await runtime.queries.getRequestBilling(request_id, true);
        try {
          expect(pending.hold?.state, wire).toBe("UNKNOWN");
          expect(pending.hold?.customerDeadlineAt).toBeTruthy();
          expect(pending.charge).toBeNull();
          expect(response.headers.has("x-gateway-cost-decimal")).toBe(false);
          if (stream) {
            expect(response.status, wire).toBe(200);
            expect(wire).toContain("OK");
            expect(wire.trimEnd()).toEndWith("data: [DONE]");
            expect(wire).not.toContain("invalid_upstream_usage");
            expect(pending.hold).toMatchObject({
              heldAtoms: "151",
              deliveryWrite: {
                prompt_tokens: "16",
                output_tokens: "3",
                missing_dimensions: ["cached_input_tokens"],
              },
            });
          } else {
            expect(response.status).toBe(502);
            expect(wire).toContain("invalid_upstream_usage");
            expect(response.headers.get("x-should-retry")).toBe("false");
            expect(response.headers.has("retry-after")).toBe(false);
            expect(pending.hold?.deliveryWrite).toBeNull();
          }
        } finally {
          expect(
            await runtime.ledger.resolveRequest({
              request_id,
              operation_id: crypto.randomUUID(),
              expected_sequence: pending.hold!.meteringSequence,
              evidence_ref: request_id,
              action: "RELEASE",
              scope: "CUSTOMER",
              actor: "fixture",
              reason: "verified missing cache partition",
            }),
          ).toMatchObject({ state: "RELEASED" });
        }
        return;
      }
      expect(response.status, wire).toBe(200);
      expect(wire).toContain("OK");
      if (stream) expect(wire.trimEnd()).toEndWith("data: [DONE]");
      const billing = await runtime.queries.getRequestBilling(
        response.headers.get("x-request-id")!,
        true,
      );
      expect(billing.hold?.state).toBe("SETTLED");
      expect(billing.charge).toMatchObject({
        usage: {
          input_tokens: String(misses),
          cached_input_tokens: misses === 5 ? "11" : "0",
          output_tokens: "3",
        },
        customerAtoms: misses === 5 ? "85" : "151",
        supplierCostAtoms: misses === 5 ? "38" : "60",
        settlementBasis: { customer: "observed", supplier: "observed" },
      });
    } finally {
      await runtime.close();
      await upstream.server.stop(true);
    }
  },
);

test.each(["customer", "supplier", "neither"] as const)(
  "symptom: changing cache-write reporting source keeps stale TTL evidence (TTL on %s)",
  async (ratedSide) => {
    const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
    const upstream = fakeUpstream("mixed-cache-writes");
    try {
      await runtime.start();
      const fixture = await setup(runtime, [upstream], {
        providerKind: "anthropic",
        prices: {
          customer: {
            rates: {
              input_tokens: rate(2),
              output_tokens: rate(3),
              cached_input_tokens: rate(1),
              ...(ratedSide === "customer"
                ? { cache_write_5m_tokens: rate(4), cache_write_1h_tokens: rate(5) }
                : { cache_write_tokens: rate(3) }),
            },
            ceilings: {
              input_tokens: "100",
              output_tokens: "100",
              cached_input_tokens: "100",
              cache_write_tokens: "200",
              cache_write_5m_tokens: "100",
              cache_write_1h_tokens: "100",
            },
          },
          supplier: {
            rates: {
              input_tokens: rate(1),
              output_tokens: rate(2),
              cached_input_tokens: rate(1),
              ...(ratedSide === "supplier"
                ? { cache_write_5m_tokens: rate(2), cache_write_1h_tokens: rate(3) }
                : { cache_write_tokens: rate(2) }),
            },
            ceilings: {
              input_tokens: "100",
              output_tokens: "100",
              cached_input_tokens: "100",
              cache_write_tokens: "200",
              cache_write_5m_tokens: "100",
              cache_write_1h_tokens: "100",
            },
          },
        },
        adapterOverrides: {
          usage_aliases: [
            { source_path: "meter.total", target: "cache_write_tokens" },
            { source_path: "meter.short", target: "cache_write_5m_tokens" },
            { source_path: "meter.long", target: "cache_write_1h_tokens" },
          ],
        },
      });
      try {
        for (const nativeFirst of [true, false]) {
          for (const layout of [
            "fresh details",
            "same total",
            "split fresh details",
            "changed total",
            "same-frame conflict",
          ] as const) {
            const total = layout === "same total" ? 6 : 8;
            const short = 5,
              long = total - short;
            const initialCache = {
              cache_creation_input_tokens: 6,
              cache_creation: { ephemeral_5m_input_tokens: 4, ephemeral_1h_input_tokens: 2 },
            };
            const nativeTotal = (value: number) => ({
              usage: { cache_creation_input_tokens: value },
            });
            const aliasTotal = (value: number) => ({ meter: { total: value } });
            const newTotal = nativeFirst ? aliasTotal(total) : nativeTotal(total);
            const newDetails = nativeFirst
              ? {
                  usage: {
                    cache_creation: {
                      ephemeral_5m_input_tokens: short,
                      ephemeral_1h_input_tokens: long,
                    },
                  },
                }
              : { meter: { short, long } };
            const bothDetails = layout === "fresh details" ? newDetails : {};
            const terminalCache =
              layout === "split fresh details" ? newDetails : { ...newTotal, ...bothDetails };
            const conflict = layout === "same-frame conflict";
            const frames = [
              {
                type: "message_start",
                message: {
                  id: "mixed-cache",
                  type: "message",
                  role: "assistant",
                  content: [],
                  usage: {
                    input_tokens: 8,
                    output_tokens: 0,
                    cache_read_input_tokens: 5,
                    ...(nativeFirst ? initialCache : {}),
                  },
                },
                ...(nativeFirst ? {} : { meter: { total: 6, short: 4, long: 2 } }),
              },
              { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
              {
                type: "content_block_delta",
                index: 0,
                delta: { type: "text_delta", text: "answer" },
              },
              {
                type: "content_block_stop",
                index: 0,
                ...(layout === "split fresh details" ? newTotal : {}),
              },
              {
                type: "message_delta",
                delta: { stop_reason: "end_turn" },
                ...terminalCache,
                ...(conflict ? aliasTotal(total + 1) : {}),
                usage: {
                  output_tokens: 9,
                  ...("usage" in terminalCache ? terminalCache.usage : {}),
                  ...(conflict ? nativeTotal(total).usage : {}),
                },
              },
              { type: "message_stop" },
            ];
            upstream.set({
              streamFrames: frames
                .map((body) => `event: ${body.type}\ndata: ${JSON.stringify(body)}\n\n`)
                .join(""),
            });
            const response = await fixture.chat(true, undefined, { includeUsage: true });
            const wire = await response.text();
            const context = `${nativeFirst ? "native first" : "alias first"}, ${layout}: ${wire}`;
            expect(response.status, context).toBe(200);
            const billing = await runtime.queries.getRequestBilling(
              response.headers.get("x-request-id")!,
            );
            const missing =
              (layout === "same total" || layout === "changed total") && ratedSide !== "neither";
            if (conflict || missing) {
              expect(billing.hold?.state, context).toBe("UNKNOWN");
              expect(billing.charge).toBeNull();
              expect(wire).toContain(conflict ? "usage_alias_conflict" : "invalid_upstream_usage");
              expect(wire).not.toContain("[DONE]");
            } else {
              const ratedDetails = layout === "fresh details" || layout === "split fresh details";
              expect(billing.hold?.state, context).toBe("SETTLED");
              expect(billing.charge, context).toMatchObject({
                customerAtoms: String(
                  48 + (ratedSide === "customer" ? 4 * short + 5 * long : 3 * total),
                ),
                supplierCostAtoms: String(
                  31 + (ratedSide === "supplier" ? 2 * short + 3 * long : 2 * total),
                ),
              });
              expect(billing.charge?.usage, context).toEqual({
                input_tokens: "8",
                cached_input_tokens: "5",
                output_tokens: "9",
                cache_write_tokens: String(total),
                ...(ratedDetails
                  ? { cache_write_5m_tokens: String(short), cache_write_1h_tokens: String(long) }
                  : {}),
              });
              expect(wire).toContain(`"prompt_tokens":${13 + total}`);
              expect(wire.trimEnd()).toEndWith("data: [DONE]");
            }
          }
        }
      } finally {
        await fixture.resolveUnknownHolds();
      }
      expect(upstream.calls()).toBe(10);
      expect(await runtime.ledger.auditConservation()).toMatchObject({
        ok: true,
        open_holds: 0,
        unknown_holds: 0,
      });
    } finally {
      await upstream.server.stop(true);
      await runtime.close();
    }
  },
);

test("symptom: a Gemini terminal cache reclassification silently lowers both ledger charges through Chat", async () => {
  const upstream = fakeUpstream("gemini-cache-split");
  const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
  try {
    await runtime.start();
    const card = (uncached: number, cache: number) => ({
      rates: {
        input_tokens: rate(uncached),
        cached_input_tokens: rate(cache),
        output_tokens: rate(1),
      },
      ceilings: { input_tokens: "50", cached_input_tokens: "50", output_tokens: "20" },
    });
    const f = await setup(runtime, [upstream], {
      providerKind: "gemini",
      prices: { customer: card(5, 1), supplier: card(3, 2) },
    });
    for (const first of [undefined, 1, 3]) {
      for (const last of [1, 3]) {
        const frame = (x: object) => "data: " + JSON.stringify(x) + "\n\n";
        upstream.set({
          streamFrames:
            frame({
              candidates: [
                { content: { role: "model", parts: [{ text: "ok" }] }, finishReason: "STOP" },
              ],
              usageMetadata: {
                promptTokenCount: 5,
                cachedContentTokenCount: first,
                candidatesTokenCount: 2,
                totalTokenCount: 7,
              },
            }) + frame({ usageMetadata: { cachedContentTokenCount: last, totalTokenCount: 7 } }),
        });
        const response = await f.chat(true);
        const wire = await response.text();
        const id = response.headers.get("x-request-id")!;
        const bill = await runtime.queries.getRequestBilling(id);
        if (first !== undefined && first !== last) {
          expect(wire).toContain("usage_alias_conflict");
          expect(bill.hold?.state).toBe("UNKNOWN");
          expect(bill.charge).toBeNull();
        } else {
          expect(wire).toContain("[DONE]");
          expect(bill.hold?.state).toBe("SETTLED");
          expect(bill.charge).toMatchObject({
            customerAtoms: String(5 * (5 - last) + last + 2),
            supplierCostAtoms: String(3 * (5 - last) + 2 * last + 2),
            usage: {
              input_tokens: String(5 - last),
              cached_input_tokens: String(last),
              output_tokens: "2",
            },
          });
        }
      }
    }
  } finally {
    await runtime.close();
    await upstream.server.stop(true);
  }
});

test("symptom: estimating an unreported Gemini prompt absorbs measured tool input into the prompt estimate", async () => {
  const upstream = fakeUpstream("gemini-tool-input");
  const runtime = createGatewayRuntime({
    config: makeConfig({ streamEstimatedSettlement: true }),
    db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const card = (input: number, output: number) => ({
      rates: { input_tokens: rate(input), output_tokens: rate(output) },
      ceilings: { input_tokens: "500", output_tokens: "100" },
    });
    const fixture = await setup(runtime, [upstream], {
      providerKind: "gemini",
      prices: { customer: card(1, 2), supplier: card(2, 1) },
    });
    const run = async (tool: number, prompt?: number) => {
      const body = {
        candidates: [{ content: { role: "model", parts: [{ text: "ok" }] }, finishReason: "STOP" }],
        usageMetadata: {
          promptTokenCount: prompt,
          toolUsePromptTokenCount: tool,
          candidatesTokenCount: 2,
        },
      };
      upstream.set({ streamFrames: "data: " + JSON.stringify(body) + "\n\n" });
      const response = await fixture.chat(true);
      await response.text();
      return runtime.queries.getRequestBilling(response.headers.get("x-request-id")!);
    };
    const baseline = await run(0);
    expect(baseline.hold?.state).toBe("SETTLED");
    const estimatedPrompt = Number(baseline.charge?.usage.input_tokens);
    expect(estimatedPrompt).toBeGreaterThan(0);
    for (const tool of [3, 100]) {
      for (const prompt of [undefined, 3]) {
        const bill = await run(tool, prompt);
        const totalInput = (prompt ?? estimatedPrompt) + tool;
        expect(bill.hold?.state).toBe("SETTLED");
        expect(bill.charge).toMatchObject({
          customerAtoms: String(totalInput + 4),
          supplierCostAtoms: String(2 * totalInput + 2),
          usage: { input_tokens: String(totalInput), output_tokens: "2" },
        });
      }
    }
    const overLimit = await run(501);
    expect(overLimit.hold?.state).toBe("UNKNOWN");
    expect(overLimit.charge).toBeNull();
  } finally {
    await runtime.close();
    await upstream.server.stop(true);
  }
});
