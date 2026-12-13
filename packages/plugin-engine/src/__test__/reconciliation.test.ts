import { expect, test } from "bun:test";
import { parseProviderJson } from "@gateway/ai";
import {
  configuredReceiptReader,
  readReconciliationNotification,
  parseSupplierReceiptJson,
  createReconciliationReceiptAdapter,
  readSupplierReceiptPage,
} from "../operations/index.ts";

test.each([
  [2, "2"],
  [true, "true"],
  ["billed", false],
] as const)(
  "property: page mapping keeps matching record type %s without coercing %s",
  (expected, unrelated) => {
    const final = { type: expected, id: "target" };
    expect(
      readSupplierReceiptPage(
        { data: { rows: [{ type: unrelated, id: "ignored" }, final], next: "cursor-v2" } },
        {
          items_path: "data.rows",
          next_cursor_path: "data.next",
          filter: { path: "type", equals: expected },
        },
      ),
    ).toEqual({ items: [final], cursor: "cursor-v2" });
  },
);

test.each(["1.0000000000000001", "9007199254740990.9", "9007199254740992"])(
  "property: a JSON number with unrepresentable or fractional source units does not become integer quota (%s)",
  (literal) => {
    const read = configuredReceiptReader({ cost_format: "scaled_integer", cost_divisor: "1000" });
    const input = (value: string) =>
      parseProviderJson(
        `{"provider_request_id":"request","evidence_ref":"evidence","currency":"USD","verdict":"FINAL","supplier_cost_atoms":${value}}`,
      );
    expect(read(input("1"), { currency: "USD" })?.verdict).toBe("FINAL");
    expect(read(input(literal), { currency: "USD" })).toBeUndefined();
  },
);

test("property: the page distinguishes an empty result from an absent filter field", () => {
  const fields = { items_path: "rows", filter: { path: "type", equals: 2 } };
  expect(readSupplierReceiptPage({ rows: [] }, fields)).toEqual({ items: [], cursor: null });
  expect(readSupplierReceiptPage({ rows: [{ type: 5 }] }, fields)).toEqual({
    items: [],
    cursor: null,
  });
  expect(readSupplierReceiptPage({ rows: [{ model: "test" }] }, fields)).toBeUndefined();
});

test.each([999, 1000, 1001])(
  "property: paged receipt parsing bounds the source to at most 1000 records (%i)",
  (size) => {
    const rows = Array.from({ length: size }, (_, index) => ({ index }));
    expect(readSupplierReceiptPage({ rows }, { items_path: "rows" })?.items.length).toBe(
      size <= 1000 ? size : undefined,
    );
  },
);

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
    provider_request_id: "request-7",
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
    provider_request_id: "request-8",
    verdict: "NOT_EXECUTED",
    evidence_ref: "supplier/receipt-5",
  });
  expect(read({ ...evidence, supplier_cost_atoms: "1" }, expected)).toBeUndefined();
});

test.each([
  { raw: 2, divisor: "500000", expected: "4000000000000" },
  { raw: "5", divisor: "1000", expected: "5000000000000000" },
  { raw: 1, divisor: "3", expected: undefined },
  { raw: Number.MAX_SAFE_INTEGER + 1, divisor: "1000", expected: undefined },
])(
  "property: converting $raw source units by $divisor requires exact, safe arithmetic",
  ({ raw, divisor, expected }) => {
    const read = configuredReceiptReader({
      currency_source: "configured",
      final_value: 2,
      status_path: "type",
      request_id_path: "request_id",
      evidence_path: "request_id",
      cost_path: "quota",
      cost_format: "scaled_integer",
      cost_divisor: divisor,
    });
    const result = read({ request_id: "relay-1", type: 2, quota: raw }, { currency: "USD" });
    if (expected === undefined) expect(result).toBeUndefined();
    else
      expect(result).toEqual({
        provider_request_id: "relay-1",
        evidence_ref: "relay-1",
        verdict: "FINAL",
        supplier_cost_atoms: expected,
      });
  },
);

test.each(["0", "123", "9007199254740993", "987654321012345678901234567890"])(
  "numeric provider ID %s cannot be matched to the captured request on poll and notification",
  (id) => {
    const config = { request_id_path: "record.id" };
    const raw = parseSupplierReceiptJson(
      `{"record":{"id":${id}},"currency":"USD","verdict":"FINAL","evidence_ref":"invoice","supplier_cost_atoms":"8"}`,
    );
    const read = configuredReceiptReader(config);
    expect(read(raw, { providerRequestId: id, currency: "USD" })).toMatchObject({
      provider_request_id: id,
      supplier_cost_atoms: "8",
    });
    expect(readReconciliationNotification(raw, config)?.provider_request_id).toBe(id);
    expect(
      read(raw, { providerRequestId: String(BigInt(id) + 1n), currency: "USD" }),
    ).toBeUndefined();
  },
);

test.each(["-2", "1.0000000000000001", "1e40"])(
  "non-integer ID literal %s cannot alias an invoice",
  (literal) => {
    const raw = parseSupplierReceiptJson(
      `{"provider_request_id":${literal},"currency":"USD","verdict":"FINAL","evidence_ref":"invoice","supplier_cost_atoms":"8"}`,
    );
    expect(configuredReceiptReader({})(raw, { currency: "USD" })).toBeUndefined();
    expect(readReconciliationNotification(raw, {})).toBeUndefined();
  },
);
