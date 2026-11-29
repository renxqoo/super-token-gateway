import { expect, test } from "bun:test";
import { createReconciliationReceiptAdapter } from "../operations/index.ts";

test("a custom receipt confirms exact supplier cost only for the expected request and currency", () => {
  const read = createReconciliationReceiptAdapter({
    status_path: "record.state",
    request_id_path: "record.id",
    evidence_path: "record.receipt",
    currency_path: "record.currency",
    cost_path: "record.charge",
    final_value: "paid",
  });
  const expected = { providerRequestId: "request-7", currency: "USD" };
  const record = {
    state: "paid",
    id: "request-7",
    receipt: "supplier/receipt-4",
    currency: "USD",
    charge: "9007199254740993",
  };
  expect(read({ record }, expected)).toEqual({
    verdict: "FINAL",
    evidence_ref: "supplier/receipt-4",
    supplier_cost_atoms: "9007199254740993",
  });
  expect(read({ record: { ...record, id: "request-8" } }, expected)).toBeUndefined();
  expect(read({ record: { ...record, currency: "EUR" } }, expected)).toBeUndefined();
  expect(read({ record: { ...record, charge: 9007199254740992 } }, expected)).toBeUndefined();
});

test("a non-execution verdict is accepted only when the receipt carries no nonzero cost", () => {
  const read = createReconciliationReceiptAdapter({ not_executed_value: "cancelled" });
  const expected = { providerRequestId: "request-8", currency: "USD" };
  const evidence = {
    verdict: "cancelled",
    evidence_ref: "supplier/receipt-5",
    currency: "USD",
    provider_request_id: "request-8",
  };
  expect(read({ ...evidence, supplier_cost_atoms: "0" }, expected)).toEqual({
    verdict: "NOT_EXECUTED",
    evidence_ref: "supplier/receipt-5",
  });
  expect(read({ ...evidence, supplier_cost_atoms: "1" }, expected)).toBeUndefined();
});
