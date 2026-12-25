import { expect, test } from "bun:test";
import { createOutputBudgetClamper, DomainError } from "../index.ts";

test("property: clamping matches exhaustive affordable outputs across rounding, a price step and competing limits", () => {
  const quoteForBound = (n: number) => ({
    customerAtoms: String(5 + Math.ceil(n / 3) + (n > 10 ? 8 : 0)),
    supplierAtoms: String(3 + Math.ceil(n / 2)),
  });
  for (const required of [1, 6, 13]) {
    for (const supplier of [3, 7, 9, 20]) {
      for (const cap of [4, 10, 16, 27]) {
        const solve = createOutputBudgetClamper({
          requestedOutputBound: 20,
          minClampedOutputTokens: 4,
          requiredOutputTokens: required,
          maxClampedOutputTokens: cap,
          originalSupplierAtoms: BigInt(supplier),
          quoteForBound,
        })!;
        for (let cash = 0; cash <= 22; cash++) {
          const candidates = Array.from({ length: 19 }, (_, i) => i + 1).filter(
            (n) =>
              n >= 4 &&
              n >= required &&
              n <= cap &&
              Number(quoteForBound(n).customerAtoms) <= cash &&
              Number(quoteForBound(n).supplierAtoms) <= supplier,
          );
          const result = solve(BigInt(cash));
          const label = JSON.stringify({ cash, required, supplier, cap });
          const max = candidates.at(-1);
          if (max === undefined) {
            expect(result, label).toMatchObject({ clamped: false, covers_input: cash >= 5 });
          } else {
            expect(result, label).toEqual({
              clamped: true,
              output_bound: max,
              customer_atoms: quoteForBound(max).customerAtoms,
              supplier_atoms: quoteForBound(max).supplierAtoms,
            });
          }
        }
      }
    }
  }
});

test("symptom: covers_input reports true when zero-output quote fails with DomainError", () => {
  const solve = createOutputBudgetClamper({
    requestedOutputBound: 100,
    minClampedOutputTokens: 16,
    originalSupplierAtoms: 1000n,
    quoteForBound: (bound) => {
      if (bound === 0) {
        throw new DomainError("billing_ceiling", "zero output unavailable");
      }
      return { customerAtoms: String(100 + bound), supplierAtoms: String(50 + bound) };
    },
  })!;

  const result = solve(50n);
  expect(result).toEqual({
    clamped: false,
    affordable_output_tokens: 0,
    requested_output_tokens: 100,
    minimum_output_tokens: 16,
    minimum_atoms: "116",
    covers_input: false,
  });
});
