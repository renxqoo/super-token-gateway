import { expect, test } from "bun:test";
import type { PricingModifierRecord } from "@gateway/ledger";
import { chat, sourceFrames } from "./conversation-moderation-fixture.ts";
import { invokeInference, jsonBody } from "./proxy-response-harness.ts";

const priority: PricingModifierRecord = {
  id: "priority-supplier",
  layer: "PRODUCT",
  kind: "MULTIPLIER",
  stacking: "MULTIPLY",
  priority: 10,
  enabled: true,
  effective_from: null,
  effective_to: null,
  time_windows: null,
  match: { side: "SUPPLIER", service_tier: "priority" },
  multiplier_numerator: "2",
  multiplier_denominator: "1",
  rate_card_price_version_id: null,
};

test.each([
  { stream: false, fast: false },
  { stream: true, fast: false },
  { stream: true, fast: true },
])(
  "symptom: estimated settlement exceeds the actual service tier hold (stream=$stream, buffered=$fast)",
  async ({ stream, fast }) => {
    for (const [service_tier, input] of [
      ["priority", 10],
      ["default", 400],
      ["priority", 400],
    ] as const) {
      const usage = { prompt_tokens: input };
      const wire = stream
        ? sourceFrames(
            [
              chat({ role: "assistant", content: "answer" }),
              { ...chat({}, "stop"), service_tier, usage },
            ],
            true,
          )
        : JSON.stringify({ ...JSON.parse(jsonBody), service_tier, usage });
      const result = await invokeInference(wire, {
        stream,
        fast,
        customerBasis: "REQUEST_COMPLETION",
        heldAtoms: "10",
        pricingModifiers: [priority],
        fields: { max_tokens: 10 },
        configOverrides: { streamEstimatedSettlement: true },
      });
      const tag = JSON.stringify({
        input,
        service_tier,
        wire: result.wire,
        held: result.requestedSupplierAtoms,
      });
      const reserved = BigInt(result.requestedSupplierAtoms!);
      const multiplier = service_tier === "priority" ? 2n : 1n;
      expect(result.requestedCustomerAtoms).toBe("10");
      expect([result.holds, result.dispatches]).toEqual([1, 1]);
      if (input === 400 && service_tier === "priority") {
        expect(BigInt(input) * multiplier).toBeGreaterThan(reserved);
        expect(result.finalized, tag).toEqual(["UNKNOWN"]);
        expect(result.settledInputs).toEqual([]);
      } else {
        expect(result.finalized, tag).toEqual(["SETTLED"]);
        const settled = result.settledInputs[0]!;
        expect(settled.usage.input_tokens).toBe(String(input));
        expect(settled.supplier_pricing_snapshot?.combined_multiplier?.numerator ?? "1").toBe(
          String(multiplier),
        );
        expect(settled.diagnostics?.details.billing_usage?.source).toBe("estimated");
        const output = BigInt(settled.usage.output_tokens!);
        expect(output).toBeGreaterThan(0n);
        expect((BigInt(input) + output) * multiplier).toBeLessThanOrEqual(reserved);
      }
    }
  },
);

test.each([{ fast: false }, { fast: true }])(
  "symptom: a partial terminal snapshot hides excess Code Interpreter calls to the same container (buffered=$fast)",
  async ({ fast }) => {
    const rates = { code_interpreter_sessions: { numerator: "3", denominator: "1" } };
    const calls = [0, 1].map((index) => ({
      id: "ci_" + index,
      type: "code_interpreter_call",
      status: "completed",
      container_id: "c1",
      code: "1+1",
      outputs: [],
    }));
    for (const [count, reported, limit] of [
      [1, 1, 1],
      [2, 1, 1],
      [2, 0, 1],
      [2, 2, 1],
      [2, 2, 2],
    ] as const) {
      const events = calls.slice(0, count).flatMap((item, output_index) => [
        {
          type: "response.output_item.added",
          output_index,
          item: { ...item, status: "in_progress" },
        },
        { type: "response.output_item.done", output_index, item },
      ]);
      const wire = sourceFrames([
        ...events,
        {
          type: "response.completed",
          response: {
            id: "resp",
            status: "completed",
            output: calls.slice(0, reported),
            usage: { input_tokens: 5, output_tokens: 4, code_interpreter_sessions: 1 },
          },
        },
      ]);
      const result = await invokeInference(wire, {
        operation: "responses",
        stream: true,
        fast,
        fields: {
          input: "go",
          max_tool_calls: limit,
          tools: [{ type: "code_interpreter", container: { type: "auto" } }],
        },
        customerRates: rates,
        supplierRates: rates,
        heldAtoms: "3",
      });
      const tag = JSON.stringify({ count, reported, limit, wire: result.wire });
      if (count <= limit) {
        expect(result.finalized, tag).toEqual(["SETTLED"]);
        expect(result.settledUsages).toMatchObject([{ code_interpreter_sessions: "1" }]);
      } else {
        expect(result.finalized, tag).toEqual(["UNKNOWN"]);
        expect(result.settledInputs).toEqual([]);
        expect(result.wire).toContain("usage_invalid");
        expect(result.wire).not.toContain("response.completed");
      }
    }
  },
);

test.each([
  { added: 0, done: null },
  { added: null, done: 0 },
  { added: 0, done: 0 },
])(
  "symptom: incomplete Responses indexes split a single call or obscure a distinct terminal item (added=$added, done=$done)",
  async ({ added, done }) => {
    const rates = { code_interpreter_sessions: { numerator: "3", denominator: "1" } };
    const item = {
      id: "ci_a",
      type: "code_interpreter_call",
      status: "completed",
      container_id: "c1",
      code: "1",
      outputs: [],
    };
    for (const id of ["ci_a", "ci_b"]) {
      const wire = sourceFrames([
        {
          type: "response.output_item.added",
          output_index: added ?? undefined,
          item: { ...item, status: "in_progress" },
        },
        { type: "response.output_item.done", output_index: done ?? undefined, item },
        {
          type: "response.completed",
          response: {
            id: "resp",
            status: "completed",
            output: [{ ...item, id }],
            usage: { input_tokens: 5, output_tokens: 4, code_interpreter_sessions: 1 },
          },
        },
      ]);
      const result = await invokeInference(wire, {
        operation: "responses",
        stream: true,
        fast: false,
        fields: {
          input: "go",
          max_tool_calls: 1,
          tools: [{ type: "code_interpreter", container: { type: "auto" } }],
        },
        customerRates: rates,
        supplierRates: rates,
      });
      if (id === item.id) {
        expect(result.finalized, result.wire).toEqual(["SETTLED"]);
        expect(result.settledUsages).toMatchObject([{ code_interpreter_sessions: "1" }]);
      } else {
        expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
        expect(result.settledInputs).toEqual([]);
        expect(result.wire).toContain("usage_invalid");
      }
    }
  },
);
