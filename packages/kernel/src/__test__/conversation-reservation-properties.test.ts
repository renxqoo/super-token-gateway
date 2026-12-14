import { expect, test } from "bun:test";
import { createOutputBudgetClamper, quoteReservation } from "../index.ts";

test.each([
  [2, 3, 5, 7],
  [5, 7, 2, 3],
  [3, 7, 3, 7],
  [1, 1, 0, 1],
] as const)(
  "a certified prompt reservation is the least upper bound of all cache splits for miss %i/%i and hit %i/%i",
  (a, b, c, d) => {
    const price = {
      id: "customer",
      provider_id: "chat",
      currency: "USD",
      basis: "PROVIDER_USAGE" as const,
      rates: {
        input_tokens: { numerator: String(a), denominator: String(b) },
        cached_input_tokens: { numerator: String(c), denominator: String(d) },
        output_tokens: { numerator: "4", denominator: "3" },
      },
      ceilings: { input_tokens: "16", cached_input_tokens: "16", output_tokens: "8" },
    };
    for (let prompt = 1; prompt <= 16; prompt++)
      for (let output = 0; output <= 8; output++) {
        const quote = quoteReservation(
          [price],
          "USD",
          { estimatedInputTokens: prompt, tokenizerBoundApplied: true },
          output || "zero",
        );
        const costs = [];
        for (let hit = 0; hit <= prompt; hit++) {
          const numerator = 3 * a * (prompt - hit) * d + 3 * c * hit * b + 4 * output * b * d;
          costs.push(Math.ceil(numerator / (3 * b * d)));
        }
        expect(Number(quote.amount_atoms), JSON.stringify({ prompt, output, costs })).toBe(
          Math.max(...costs),
        );
        expect(quote.text_input_source).toBe("tokenizer");
      }
  },
);

test("the selected output is the largest jointly affordable limit across rounding plateaus, minimums and both funding limits", () => {
  for (const requested of [1, 2, 7, 17])
    for (const minimum of [1, 4])
      for (const required of [0, 3]) {
        for (const cap of [1, 6, requested])
          for (const supplier of [3, 6, 25]) {
            const tariff = (n: number) => ({
              customerAtoms: String(5 + Math.ceil((2 * n) / 3)),
              supplierAtoms: String(3 + Math.ceil(n / 2)),
            });
            const selected: number[] = [];
            const clamp = createOutputBudgetClamper({
              requestedOutputBound: requested,
              minClampedOutputTokens: minimum,
              requiredOutputTokens: required,
              maxClampedOutputTokens: cap,
              originalSupplierAtoms: BigInt(supplier),
              quoteForBound: (n) => ({ ...tariff(n), limit: n }),
              onSelected: (q) => {
                selected.push(q.limit);
              },
            })!;
            for (let balance = 4; balance < Number(tariff(requested).customerAtoms); balance++) {
              selected.length = 0;
              const result = clamp(BigInt(balance));
              const legal = Array.from({ length: requested - 1 }, (_, i) => i + 1).filter(
                (n) => n <= cap && 2 * n <= 3 * (balance - 5) && n <= 2 * (supplier - 3),
              );
              const best = legal.at(-1) ?? 0;
              const eligible = best >= required && best >= Math.min(minimum, requested);
              const context = JSON.stringify({
                requested,
                minimum,
                required,
                cap,
                supplier,
                balance,
              });
              if (eligible)
                expect(result, context).toMatchObject({
                  clamped: true,
                  output_bound: best,
                  customer_atoms: tariff(best).customerAtoms,
                  supplier_atoms: tariff(best).supplierAtoms,
                });
              else
                expect(result, context).toMatchObject({
                  clamped: false,
                  affordable_output_tokens: best,
                  covers_input: balance >= 5,
                });
              expect(selected, context).toEqual(eligible ? [best] : []);
            }
          }
      }
});
