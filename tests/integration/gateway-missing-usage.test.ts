import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  createIntelligentRoutingFixture,
  seedRoutingProperty,
  startMockUpstream,
  tokenPrice,
} from "./intelligent-routing-fixture.ts";

const fx = createIntelligentRoutingFixture("missing_usage");

test.each([
  ["estimated", true, { prompt_tokens: 10 }, {}, null, ["10", "1"]],
  ["missing-input", true, { completion_tokens: 4 }, {}, null, ["2", "4"]],
  [
    "client-tool",
    true,
    { prompt_tokens: 10 },
    {
      tool_calls: [
        { id: "call_1", index: 0, type: "function", function: { name: "lookup", arguments: "{}" } },
      ],
    },
    null,
    ["10", "3"],
  ],
  ["strict", false, { prompt_tokens: 10 }, {}, "invalid_upstream_usage", null],
  [
    "conflicting-total",
    true,
    { prompt_tokens: 10, total_tokens: 10 },
    {},
    "usage_alias_conflict",
    null,
  ],
  [
    "unmetered-audio",
    true,
    { prompt_tokens: 10 },
    { audio: { data: "AQID" } },
    "invalid_upstream_usage",
    null,
  ],
] as const)(
  "symptom: completed Chat with missing output tokens follows the same billing policy on both transports (%s)",
  async (scenario, estimate, usage, extraOutput, errorCode, expectedTokens) => {
    const settles = errorCode === null;
    const finishReason = scenario === "client-tool" ? "tool_calls" : "stop";
    const upstream = startMockUpstream("missing-usage", async (request) => {
      const { stream } = (await request.json()) as { stream?: boolean };
      if (!stream) {
        return Response.json({
          id: "completion",
          object: "chat.completion",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "OK", ...extraOutput },
              finish_reason: finishReason,
            },
          ],
          usage,
        });
      }
      const frames = [
        {
          choices: [
            { index: 0, delta: { content: "OK", ...extraOutput }, finish_reason: finishReason },
          ],
        },
        { choices: [], usage },
      ];
      return new Response(
        frames.map((body) => `data: ${JSON.stringify(body)}\n\n`).join("") + "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      );
    });
    const runtime = createGatewayRuntime({
      config: fx.makeConfig({ streamEstimatedSettlement: estimate }),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const { request } = await seedRoutingProperty(runtime, [
        {
          upstream,
          cost: 1,
          supplierPricing: tokenPrice("1", "1"),
          retryPolicy: { max_attempts: 1 },
        },
      ]);
      for (const stream of [false, true]) {
        const response = await request(
          {
            stream,
            max_tokens: 16,
            ...(scenario === "client-tool" && {
              tools: [
                { type: "function", function: { name: "lookup", parameters: { type: "object" } } },
              ],
            }),
          },
          {},
        );
        const wire = await response.text();
        expect(response.status, wire).toBe(stream || settles ? 200 : 502);
        expect(wire).toContain(errorCode ?? "OK");
        if (stream) expect(wire.includes("[DONE]")).toBe(settles);
        const requestId = response.headers.get("x-request-id")!;
        const { hold, charge } = await runtime.queries.getRequestBilling(requestId, true);
        expect(hold?.state).toBe(settles ? "SETTLED" : "UNKNOWN");
        if (settles) {
          const [input, output] = expectedTokens!;
          expect(charge).toMatchObject({
            supplierCostAtoms: String(Number(input) + Number(output)),
            usage: { input_tokens: input, output_tokens: output },
            settlementBasis: {
              customer: "request_completion",
              supplier: "estimated",
              estimated_dimensions: [
                scenario === "missing-input" ? "input_tokens" : "output_tokens",
              ],
            },
          });
          const [attempt] = await fx.db`SELECT details FROM public.inference_attempt_diagnostics
            WHERE request_id = ${requestId}`;
          expect(attempt?.details.billing_usage).toMatchObject({
            status: "complete",
            source: "estimated",
          });
          const { items } = await runtime.queries.listCharges({
            request_id: requestId,
            includeSettlementBasis: true,
          });
          expect(items).toHaveLength(1);
          expect(items[0]?.settlementBasis).toEqual(charge?.settlementBasis);
          const [frozen] = await fx.db`
            SELECT customer, supplier, estimated_dimensions
            FROM public.billing_charge_settlement_bases WHERE charge_id = ${charge!.id}
          `;
          expect(frozen).toEqual(charge?.settlementBasis);
          if (scenario === "estimated" && !stream) {
            const chosenAttempt = charge!.selectedAttemptId;
            await fx.db`
              INSERT INTO public.inference_attempt_diagnostics (attempt_id, request_id, write_version, details)
              VALUES (${crypto.randomUUID()}, ${requestId}, 1, '{"billing_usage":{"status":"complete","source":"observed"}}')
            `;
            await fx.db`DELETE FROM public.billing_charge_settlement_bases WHERE charge_id = ${charge!.id}`;
            const legacy = await runtime.queries.getRequestBilling(requestId, true);
            expect(legacy.charge?.settlementBasis).toEqual({
              customer: "request_completion",
              supplier: "estimated",
              estimated_dimensions: null,
            });
            await fx.db`DELETE FROM public.inference_attempt_diagnostics WHERE attempt_id = ${chosenAttempt}`;
            const missing = await runtime.queries.getRequestBilling(requestId, true);
            expect(missing.charge?.settlementBasis).toEqual({
              customer: "request_completion",
              supplier: "unrecorded",
              estimated_dimensions: null,
            });
          }
        } else {
          expect(charge).toBeNull();
        }
      }
      expect(upstream.calls()).toBe(2);
    } finally {
      await runtime.close();
      await upstream.stop();
    }
  },
);
