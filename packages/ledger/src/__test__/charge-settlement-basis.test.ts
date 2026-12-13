import { expect, test } from "bun:test";
import { chargeSettlementBasis } from "../charge-settlement-basis.ts";
import type { CommitTerminalInput } from "../types.ts";

function interruptedRequest(): CommitTerminalInput {
  return {
    request_id: "request",
    selected_attempt_id: "attempt",
    channel_id: "channel",
    billing_price_id: "customer",
    cost_version_id: "supplier",
    usage: { input_tokens: "4", output_tokens: "2" },
    billing_basis: "PROVIDER_USAGE",
    billing_pricing: {
      currency: "USD",
      rates: { output_tokens: { numerator: "1", denominator: "1" } },
    },
    supplier_basis: "PROVIDER_USAGE",
    supplier_pricing: {
      currency: "USD",
      rates: { input_tokens: { numerator: "1", denominator: "1" } },
    },
    supplier_currency: "USD",
    diagnostics: {
      request_id: "request",
      attempt_id: "attempt",
      write_version: 1,
      details: {
        order: 1,
        channel: "upstream",
        billing_usage: {
          status: "complete",
          source: "estimated",
          estimated_dimensions: ["input_tokens"],
          partial_observation: true,
        },
      },
    },
  };
}

test("an interrupted request keeps observed partial output distinct from the estimated input it used", () => {
  expect(chargeSettlementBasis(interruptedRequest())).toEqual({
    customer: "observed_partial",
    supplier: "estimated",
    estimated_dimensions: ["input_tokens"],
  });
});

test("property: swapping price cards swaps the estimated side without changing the recorded dimensions", () => {
  for (const partial of [true, false]) {
    for (const dimension of ["input_tokens", "output_tokens"] as const) {
      const request = interruptedRequest();
      const diagnostics = request.diagnostics!;
      diagnostics.details.billing_usage = {
        status: "complete",
        source: "estimated",
        estimated_dimensions: [dimension],
        ...(partial && { partial_observation: true }),
      };
      for (const swapped of [true, false]) {
        const input = swapped
          ? {
              ...request,
              billing_pricing: request.supplier_pricing,
              supplier_pricing: request.billing_pricing,
            }
          : request;
        const estimatedCustomer = swapped === (dimension === "input_tokens");
        const observed = partial ? "observed_partial" : "observed";
        expect(
          chargeSettlementBasis(input),
          JSON.stringify({ partial, dimension, swapped }),
        ).toEqual({
          customer: estimatedCustomer ? "estimated" : observed,
          supplier: estimatedCustomer ? observed : "estimated",
          estimated_dimensions: [dimension],
        });
      }
    }
  }
});

test("property: neither a failed attempt nor another request can label a charge as estimated", () => {
  const input = interruptedRequest();
  for (const key of ["request_id", "selected_attempt_id"] as const) {
    const mismatched = { ...input, [key]: "other" };
    expect(chargeSettlementBasis(mismatched), key).toEqual({
      customer: "unrecorded",
      supplier: "unrecorded",
      estimated_dimensions: [],
    });
    for (const origin of ["receipt", "manual"] as const) {
      expect(chargeSettlementBasis(mismatched, origin)).toEqual({
        customer: origin,
        supplier: origin,
        estimated_dimensions: [],
      });
    }
  }
});
