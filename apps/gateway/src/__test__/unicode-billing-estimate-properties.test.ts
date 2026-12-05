import { expect, test } from "bun:test";
import type { PriceVersionRecord } from "@gateway/ledger";
import { buildEstimatedStreamUsage, buildModerationUsageFallback } from "../inference/usage.ts";

const customerPrice: PriceVersionRecord = {
  id: "unicode-customer",
  side: "CUSTOMER",
  currency: "USD",
  basis: "PROVIDER_USAGE",
  source_digest: "estimate",
  rates: {
    input_tokens: { numerator: "1", denominator: "1" },
    output_tokens: { numerator: "1", denominator: "1" },
  },
  ceilings: { input_tokens: "100", output_tokens: "100" },
};
const supplierPrice: PriceVersionRecord = {
  ...customerPrice,
  id: "unicode-supplier",
  side: "SUPPLIER",
};

test.each([
  { text: "猫", estimated: "1" },
  { text: "🙂", estimated: "1" },
  { text: "a🙂猫b", estimated: "3" },
  { text: "abcd𠀀🚀", estimated: "3" },
])(
  "symptom: billing changes when equivalent Unicode input $text is sent as UTF-8 bytes",
  ({ text, estimated }) => {
    for (const preparedBody of [text, new TextEncoder().encode(text)]) {
      const options = {
        preparedBody,
        outputStats: { asciiChars: 4, nonAsciiChars: 0, chunks: 1 },
        customerPrice,
        supplierPrice,
        customerPricing: { currency: "USD", rates: customerPrice.rates },
        supplierPricing: { currency: "USD", rates: supplierPrice.rates },
        heldCustomerAtoms: 100n,
        heldSupplierAtoms: 100n,
      };
      const expected = { input_tokens: estimated, output_tokens: "1" };
      expect(buildModerationUsageFallback(undefined, 1, 4, options)).toEqual(expected);
      expect(
        buildEstimatedStreamUsage({
          ...options,
          operation: "chat",
          observedUsage: undefined,
          inputChars: undefined,
          streamCompleted: false,
          allowEstimation: true,
        }),
      ).toEqual({ usage: expected, estimated: true });
    }
  },
);
