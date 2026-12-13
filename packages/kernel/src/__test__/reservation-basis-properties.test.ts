import { expect, test } from "bun:test";
import { quoteReservation, type ReservationPrice } from "../index.ts";
const row: ReservationPrice = {
  id: "p",
  provider_id: "p",
  currency: "USD",
  basis: "PROVIDER_USAGE",
  rates: {
    input_tokens: { numerator: "100", denominator: "1" },
    output_tokens: { numerator: "1", denominator: "1" },
  },
  ceilings: { output_tokens: "1000" },
};
test.each([1, 255, 1000])(
  "symptom: a missing ceiling silently reserves zero for %i priced input tokens",
  (estimatedInputTokens) => {
    const quote = (price: ReservationPrice) =>
      quoteReservation([price], "USD", { estimatedInputTokens, visibleInputTokens: 1 }, 2)
        .amount_atoms;
    expect(quote({ ...row, ceilings: { ...row.ceilings, input_tokens: "1000" } })).toBe(
      String(100 * estimatedInputTokens + 2),
    );
    expect(
      quote({
        ...row,
        rates: { ...row.rates, input_tokens: { numerator: "0", denominator: "1" } },
      }),
    ).toBe("2");
    expect(() => quote(row)).toThrow(/ceiling.*input_tokens/);
  },
);
test.each(["REQUEST_COMPLETION", "INPUT_CHARACTERS"] as const)(
  "symptom: %s over-reserves unrelated provider token fees",
  (basis) => {
    for (const tokens of ["1", "1000", "9007199254740993"]) {
      const price = {
        ...row,
        basis,
        rates: {
          ...row.rates,
          requests: { numerator: "10", denominator: "1" },
          characters: { numerator: "3", denominator: "1" },
        },
        ceilings: { ...row.ceilings, requests: "1", characters: "500", input_tokens: tokens },
      };
      expect(quoteReservation([price], "USD", { inputCharacters: "5" }, 2).amount_atoms).toBe(
        basis === "REQUEST_COMPLETION" ? "10" : "25",
      );
    }
  },
);

test.each([
  [30, 30, "20"],
  [31, 30, "21"],
  [31, 29, "20"],
] as const)(
  "mixed pricing loses the original three characters or rounds %i + %i tokens separately (expected %s)",
  (input, output, total) => {
    const third = { numerator: "1", denominator: "3" };
    for (const ceiling of ["60", "100"]) {
      const customer: ReservationPrice = {
        ...row,
        basis: "INPUT_CHARACTERS",
        rates: { characters: { numerator: "2", denominator: "1" } },
        ceilings: { characters: "8" },
      };
      const supplier: ReservationPrice = {
        ...row,
        rates: { input_tokens: third, output_tokens: third },
        ceilings: { input_tokens: ceiling, output_tokens: "60" },
      };
      const measured = {
        inputCharacters: "3",
        estimatedInputTokens: input,
        visibleInputTokens: input,
      };
      expect(quoteReservation([customer], "USD", measured, output).amount_atoms).toBe("6");
      expect(quoteReservation([supplier], "USD", measured, output).amount_atoms).toBe(total);
      expect(() =>
        quoteReservation([customer], "USD", { ...measured, inputCharacters: undefined }, output),
      ).toThrow(expect.objectContaining({ code: "invalid_request" }));
      expect(() =>
        quoteReservation(
          [supplier],
          "USD",
          { ...measured, visibleInputTokens: Number(ceiling) + 1 },
          output,
        ),
      ).toThrow(expect.objectContaining({ code: "input_reservation_ceiling" }));
    }
  },
);
