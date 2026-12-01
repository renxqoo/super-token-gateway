import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  db,
  fakeUpstream,
  internalCall,
  makeConfig,
  registerRoutingFixture,
  setup,
} from "./smart-routing-fixture.ts";

registerRoutingFixture();

const fixedFee = {
  basis: "REQUEST_COMPLETION" as const,
  rates: { requests: { numerator: "7", denominator: "1" } },
  ceilings: { requests: "1" },
};

test.each(["customer", "supplier"] as const)(
  "symptom: pricing simulation mishandles a fixed %s fee when usage is omitted",
  async (fixedSide) => {
    const upstream = fakeUpstream("mixed-basis-pricing");
    const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
    try {
      await runtime.start();
      const tokens = {
        rates: {
          input_tokens: { numerator: "2", denominator: "1" },
          output_tokens: { numerator: "1", denominator: "1" },
        },
        ceilings: { input_tokens: "100", output_tokens: "100" },
      };
      const fixture = await setup(runtime, [upstream], {
        prices: {
          customer: fixedSide === "customer" ? fixedFee : tokens,
          supplier: fixedSide === "supplier" ? fixedFee : tokens,
        },
      });
      const quote = { model: fixture.model, operation: "chat", currency: "USD" };
      const simulate = (input: object) =>
        internalCall(runtime.internalApp, "POST", "/internal/v1/pricing/simulate", {
          ...quote,
          ...input,
        });
      const estimate = await simulate({});
      expect(estimate.status).toBe(200);
      expect(estimate.data[`${fixedSide}_breakdown`]).toMatchObject({ total_atoms: "7" });
      const meteredSide = fixedSide === "customer" ? "supplier" : "customer";
      expect(estimate.data[`${meteredSide}_breakdown`]).toBeUndefined();
      expect(estimate.data.margin).toBeUndefined();

      const measured = await simulate({ usage: { input_tokens: "5", output_tokens: "3" } });
      expect(measured.status).toBe(200);
      expect(measured.data[`${meteredSide}_breakdown`]).toMatchObject({ total_atoms: "13" });
      expect(measured.data.margin).toMatchObject({
        gross_margin_atoms: fixedSide === "customer" ? "-6" : "6",
      });
      expect((await simulate({ usage: { output_tokens: "3" } })).status).toBe(400);
      expect(upstream.calls()).toBe(0);
    } finally {
      await runtime.close();
      await upstream.server.stop(true);
    }
  },
);

test("symptom: fixed-fee pricing simulation accepts invalid usage evidence", async () => {
  const upstream = fakeUpstream("fixed-basis-usage-validation");
  const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
  try {
    await runtime.start();
    const fixture = await setup(runtime, [upstream], {
      prices: { customer: fixedFee, supplier: fixedFee },
    });
    const simulate = (usage: Record<string, string>) =>
      internalCall(runtime.internalApp, "POST", "/internal/v1/pricing/simulate", {
        model: fixture.model,
        operation: "chat",
        currency: "USD",
        usage,
      });
    const valid = await simulate({ cache_write_tokens: "3", cache_write_5m_tokens: "2" });
    expect(valid.status).toBe(200);
    expect(valid.data.customer_breakdown).toMatchObject({ total_atoms: "7" });
    const fractional = await simulate({ input_tokens: "1.5" });
    expect(fractional.status).toBe(400);
    expect(fractional.data.error).toMatchObject({ code: "validation_error" });
    const reasoning = await simulate({ output_tokens: "1", reasoning_tokens: "2" });
    expect(reasoning.status).toBe(400);
    expect(reasoning.data.error).toMatchObject({ code: "validation_error" });
    const inconsistent = await simulate({ cache_write_tokens: "3", cache_write_5m_tokens: "4" });
    expect(inconsistent.status).toBe(400);
    expect(inconsistent.data.error).toMatchObject({ code: "validation_error" });
  } finally {
    await runtime.close();
    await upstream.server.stop(true);
  }
});

test("symptom: character-only simulation cannot quote a character price beside a metered supplier price", async () => {
  const upstream = fakeUpstream("mixed-character-basis-pricing");
  const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
  try {
    await runtime.start();
    const fixture = await setup(runtime, [upstream], {
      operation: "speech",
      prices: {
        customer: {
          basis: "INPUT_CHARACTERS",
          rates: { characters: { numerator: "3", denominator: "1" } },
          ceilings: { characters: "100" },
        },
        supplier: {
          rates: { audio_seconds: { numerator: "4", denominator: "1" } },
          ceilings: { audio_seconds: "10" },
        },
      },
    });
    for (const [input, count] of [
      ["A", 1],
      ["abcdefgh", 8],
      ["界😀a", 3],
    ] as const) {
      const amount = String(count * 3);
      const quote = await internalCall(
        runtime.internalApp,
        "POST",
        "/internal/v1/pricing/simulate",
        {
          model: fixture.model,
          operation: "speech",
          currency: "USD",
          input_characters: String(count),
        },
      );
      expect(quote.status).toBe(200);
      expect(quote.data.customer_breakdown).toMatchObject({ total_atoms: amount });
      expect(quote.data.customer_reservation).toMatchObject({ amount_atoms: amount });
      expect(quote.data.supplier_breakdown).toBeUndefined();
      expect(quote.data.margin).toBeUndefined();
      upstream.set({
        streamFrames:
          'data: {"type":"speech.audio.delta","audio":"YWJj"}\n\ndata: {"usage":{"audio_seconds":2}}\n\nevent: speech.audio.done\ndata: {"type":"speech.audio.done"}\n\n',
      });
      const response = await fixture.speech(input);
      expect(response.status).toBe(200);
      const wire = await response.text();
      expect(wire).toContain("speech.audio.done");
      const billing = await internalCall(
        runtime.internalApp,
        "GET",
        "/internal/v1/requests/" + response.headers.get("x-request-id"),
      );
      expect(billing.status).toBe(200);
      expect(billing.data).toMatchObject({
        hold: { state: "SETTLED" },
        charge: { customerAtoms: amount, supplierCostAtoms: "8" },
      });
    }
    const incomplete = await internalCall(
      runtime.internalApp,
      "POST",
      "/internal/v1/pricing/simulate",
      {
        model: fixture.model,
        operation: "speech",
        currency: "USD",
        usage: { input_tokens: "5" },
      },
    );
    expect(incomplete.status).toBe(400);
  } finally {
    await runtime.close();
    await upstream.server.stop(true);
  }
});
