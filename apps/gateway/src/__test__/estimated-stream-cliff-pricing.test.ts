import { expect, test } from "bun:test";
import type { Pricing, PricingSnapshot } from "@gateway/kernel";
import type { PriceVersionRecord } from "@gateway/ledger";
import { observePlaintext, TokenizerOutputCapture } from "@gateway/protocol";
import type { AttemptResponse } from "../inference/attempt-response.ts";
import { settleInterruptedStream } from "../inference/interrupted-stream-settlement.ts";
import { buildEstimatedStreamUsage, buildModerationUsageFallback } from "../inference/usage.ts";

import { invokeInference } from "./proxy-response-harness.ts";
import { chat, sourceFrames } from "./conversation-moderation-fixture.ts";

const usdRate = (atoms: number) => ({ numerator: String(atoms), denominator: "1" });

const rates: Pricing["rates"] = {
  input_tokens: { numerator: "1", denominator: "1" },
  output_tokens: { numerator: "1", denominator: "1" },
};
const customerPrice: PriceVersionRecord = {
  id: "customer",
  side: "CUSTOMER",
  currency: "USD",
  basis: "PROVIDER_USAGE",
  rates,
  ceilings: { input_tokens: "1000", output_tokens: "1000" },
  source_digest: "test",
};
const supplierPrice: PriceVersionRecord = { ...customerPrice, id: "supplier", side: "SUPPLIER" };
const customerPricing: Pricing = { currency: "USD", rates };
const supplierPricing: Pricing = { currency: "USD", rates };

function cliffSnapshot(
  customerPrice: PriceVersionRecord,
  driver: "output_tokens" | "cache_write_5m_tokens",
  threshold: number,
): PricingSnapshot {
  return {
    version: 1,
    rated_at: "2026-06-15T12:00:00Z",
    side: "CUSTOMER",
    currency: "USD",
    base_currency: "USD",
    rate_card_id: customerPrice.id,
    basis: "PROVIDER_USAGE",
    effective_card: {
      id: customerPrice.id,
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      rates: { output_tokens: usdRate(100) },
      ceilings: { output_tokens: "1000" },
      cliff: {
        driver: [driver],
        tiers: [
          { min_driver: "0", rates: {} },
          { min_driver: String(threshold), rates: { output_tokens: usdRate(2) } },
        ],
      },
    },
    matched_matrix_index: null,
    applied_modifiers: [],
    fx_version_id: null,
    fx_rate: null,
    combined_multiplier: usdRate(1),
  };
}

test("symptom: interrupted and moderated streams miss affordable usage above a price cliff", () => {
  const outputStats = { asciiChars: 400, nonAsciiChars: 0, chunks: 1 };
  const preparedBody = "{}";
  const observedUsage = { input_tokens: "1" };
  for (const threshold of [40, 50, 62, 80, 95]) {
    const customerSnapshot = cliffSnapshot(customerPrice, "output_tokens", threshold);
    for (const budget of [100, threshold * 2 - 1, threshold * 2, threshold * 2 + 11, 200]) {
      let expected = 0;
      for (let output = 1; output <= 100; output++) {
        if (output * (output < threshold ? 100 : 2) <= budget) expected = output;
      }
      const options = {
        customerPrice,
        supplierPrice,
        customerPricing,
        supplierPricing,
        customerSnapshot,
        heldCustomerAtoms: BigInt(budget),
        heldSupplierAtoms: 1000n,
        preparedBody,
        outputStats,
      };
      const interrupted = buildEstimatedStreamUsage({
        ...options,
        operation: "chat",
        observedUsage,
        inputChars: undefined,
        streamCompleted: false,
      });
      const moderated = buildModerationUsageFallback(observedUsage, 2, 400, options);
      const detail = `threshold=${threshold} budget=${budget}`;
      expect(interrupted?.usage.input_tokens, detail).toBe(expected ? "1" : undefined);
      expect(interrupted?.usage.output_tokens, detail).toBe(
        expected ? String(expected) : undefined,
      );
      expect(moderated?.output_tokens, detail).toBe(String(expected));
    }
  }
});

test.each([1, 3, 4, 5, 51])(
  "property: an ambiguous cache write total of %i cannot price a missing TTL driver",
  (aggregate) => {
    const observedUsage = { input_tokens: "1", cache_write_tokens: String(aggregate) };
    const options = {
      customerPrice,
      supplierPrice,
      customerPricing,
      supplierPricing,
      customerSnapshot: cliffSnapshot(customerPrice, "cache_write_5m_tokens", 4),
      heldCustomerAtoms: 200n,
      heldSupplierAtoms: 1000n,
      preparedBody: "{}",
      outputStats: { asciiChars: 400, nonAsciiChars: 0, chunks: 1 },
    };
    expect(
      buildEstimatedStreamUsage({
        ...options,
        operation: "messages",
        observedUsage,
        inputChars: undefined,
        streamCompleted: false,
      }),
    ).toBeNull();
    expect(buildModerationUsageFallback(observedUsage, 2, 400, options)).toBeNull();
  },
);

test.each(["CUSTOMER", "SUPPLIER"] as const)(
  "exact moderation usage requires every %s cliff driver even when both token totals are observed",
  (side) => {
    const card = side === "SUPPLIER" ? supplierPrice : customerPrice;
    const snapshot = cliffSnapshot(card, "cache_write_5m_tokens", 4);
    snapshot.side = side;
    snapshot.effective_card.side = side;
    const options = {
      customerPrice,
      supplierPrice,
      customerPricing,
      supplierPricing,
      ...(side === "CUSTOMER" ? { customerSnapshot: snapshot } : { supplierSnapshot: snapshot }),
      heldCustomerAtoms: 0n,
      heldSupplierAtoms: 0n,
      preparedBody: "{}",
      outputStats: { asciiChars: 12, nonAsciiChars: 0, chunks: 1 },
    };
    for (const output of ["0", "3", "17"]) {
      const observed = { input_tokens: "1", output_tokens: output, cache_write_tokens: "4" };
      expect(buildModerationUsageFallback(observed, 2, 12, options)).toBeNull();
      const disambiguated = { ...observed, cache_write_5m_tokens: "4" };
      expect(buildModerationUsageFallback(disambiguated, 2, 12, options)).toEqual(disambiguated);
    }
  },
);

test("symptom: estimated prompt total counted the observed cache partition twice", () => {
  for (const cacheRead of [0, 1, 40, 100]) {
    for (const cacheWrite of [0, 30, 71]) {
      const measured = 27 + cacheRead + cacheWrite;
      for (const partition of [
        { cache_write_tokens: String(cacheWrite) },
        { cache_write_5m_tokens: String(cacheWrite), cache_write_1h_tokens: "0" },
        {
          cache_write_tokens: String(cacheWrite),
          cache_write_5m_tokens: String(cacheWrite),
          cache_write_1h_tokens: "0",
        },
      ]) {
        const observedUsage = {
          cached_input_tokens: String(cacheRead),
          output_tokens: "3",
          ...partition,
        };
        const result = buildEstimatedStreamUsage({
          operation: "messages",
          customerPrice,
          supplierPrice,
          customerPricing,
          supplierPricing,
          heldCustomerAtoms: 1000n,
          heldSupplierAtoms: 1000n,
          preparedBody: "{}",
          outputStats: { asciiChars: 4, nonAsciiChars: 0, chunks: 1 },
          observedUsage,
          inputChars: undefined,
          finalOutputUsage: true,
          streamCompleted: false,
          tokenizerEstimate: { input_tokens: measured },
        });
        expect(result?.usage, JSON.stringify(observedUsage)).toMatchObject({
          input_tokens: "27",
          ...observedUsage,
        });
      }
    }
  }
});

test.each(["before", "during", "after"] as const)(
  "symptom: a shared permit revoked %s tokenization applies the wrong interrupted settlement",
  async (when) => {
    const wasInvoked = Promise.withResolvers<void>();
    const finishTokenizer = Promise.withResolvers<Uint8Array>();
    const bytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
    const plugin = {
      id: "tokenizer",
      capability: "TOKENIZER",
      kind: "WASM",
      enabled: true,
      digest: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
      wasm_bytes: bytes,
      manifest: { tokenizer: { provider: "fixture", upstream_model: "example", protocol: "chat" } },
      version: "1",
    };
    const signal = new AbortController().signal;
    const stats = {
      asciiChars: 0,
      nonAsciiChars: 0,
      chunks: 0,
      capture: new TokenizerOutputCapture(),
    };
    observePlaintext(stats, "visible output");
    let permitRevoked = when === "before";
    let invocations = 0;
    let charged = 0;
    const context = {
      resources: { serverInterrupted: () => permitRevoked },
      accounting: { isSettled: false, heldLimits: { customerAtoms: 1000n, supplierAtoms: 1000n } },
      telemetry: { noteTokenizer() {}, noteEstimatedUsage() {} },
      pluginSignal: signal,
      preRequestAudit: [],
      customer: { price: customerPrice },
      prepared: {
        resolvedProvider: { name: "fixture" },
        upstreamProtocol: "chat",
        body: "{}",
      },
      candidate: {
        route: {
          upstream_model: "example",
          adapter_overrides: { tokenizer: { plugin_id: plugin.id, mode: "billing" } },
        },
        costPrice: supplierPrice,
      },
      request: {
        operation: "chat",
        state: { pricingOf: () => customerPricing },
        snap: { plugins: new Map([[plugin.id, plugin]]), revokedPlugins: new Set() },
        billingAccount: { id: "tenant" },
        deps: {
          config: { streamEstimatedSettlement: true },
          snapshot: { pluginRevisionSignal: () => signal },
          getTokenizerExecutor: () => ({
            compile() {},
            invoke() {
              invocations++;
              wasInvoked.resolve();
              return finishTokenizer.promise;
            },
          }),
        },
      },
      async settle() {
        charged++;
        if (when === "after") permitRevoked = true;
      },
    } as unknown as AttemptResponse;
    const settling = settleInterruptedStream(
      context,
      () => ({
        usage: { input_tokens: "7" },
        finalOutputUsage: false,
      }),
      stats,
    );
    if (when !== "before") {
      await Promise.race([
        wasInvoked.promise,
        settling.then(() => {
          throw new Error("Tokenizer did not start");
        }),
      ]);
      permitRevoked = when === "during";
      finishTokenizer.resolve(new TextEncoder().encode('{"output_tokens":4}'));
    }
    expect(await settling).toBe(when === "after");
    expect(invocations).toBe(when === "before" ? 0 : 1);
    expect(charged).toBe(when === "after" ? 1 : 0);
  },
);

test.each([false, true])(
  "symptom: an inactive output tariff prevents charging for verified input (stream=%s)",
  async (stream) => {
    for (const threshold of [3, 9]) {
      for (const input of [threshold - 1, threshold, threshold + 1]) {
        const usage = { prompt_tokens: input };
        const body = stream
          ? sourceFrames([chat({ content: "ok" }), chat({}, "stop"), { choices: [], usage }], true)
          : JSON.stringify({
              choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
              usage,
            });
        const result = await invokeInference(body, {
          stream,
          configOverrides: { streamEstimatedSettlement: false },
          supplierBasis: "REQUEST_COMPLETION",
          customerRates: { input_tokens: usdRate(2), output_tokens: usdRate(0) },
          customerPricingSpec: {
            cliff: {
              driver: ["input_tokens"],
              tiers: [
                { min_driver: "0", rates: {} },
                { min_driver: String(threshold), rates: { output_tokens: usdRate(3) } },
              ],
            },
          },
        });
        expect(result.finalized, result.wire).toEqual([input < threshold ? "SETTLED" : "UNKNOWN"]);
        expect(result.settledUsages).toEqual(
          input < threshold ? [{ input_tokens: String(input) }] : [],
        );
      }
    }
  },
);
