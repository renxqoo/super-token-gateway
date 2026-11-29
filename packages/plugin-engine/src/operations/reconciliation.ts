const forbiddenPathParts = new Set(["__proto__", "prototype", "constructor"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fieldPath(value: unknown, fallback: string): string[] {
  const field = value ?? fallback;
  if (
    typeof field !== "string" ||
    field.length > 128 ||
    !/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(field)
  )
    throw Error("Invalid reconciliation receipt field path");
  const parts = field.split(".");
  if (parts.some((part) => forbiddenPathParts.has(part)))
    throw Error("Invalid reconciliation receipt field path");
  return parts;
}

function getField(value: unknown, path: string[]): unknown {
  for (const part of path) {
    if (!isRecord(value) || !Object.hasOwn(value, part)) return;
    value = value[part];
  }
  return value;
}

type Receipt =
  | { evidence_ref: string; verdict: "FINAL"; supplier_cost_atoms: string }
  | { evidence_ref: string; verdict: "NOT_EXECUTED" };

export function createReconciliationReceiptAdapter(config: Record<string, unknown>) {
  const finalValue = config.final_value ?? "FINAL";
  const notExecutedValue = config.not_executed_value ?? null;
  if (
    typeof finalValue !== "string" ||
    !finalValue ||
    finalValue.length > 64 ||
    (notExecutedValue !== null &&
      (typeof notExecutedValue !== "string" ||
        !notExecutedValue ||
        notExecutedValue.length > 64)) ||
    finalValue === notExecutedValue
  )
    throw Error("Invalid reconciliation connector verdict");

  const statusPath = fieldPath(config.status_path, "verdict");
  const requestIdPath = fieldPath(config.request_id_path, "provider_request_id");
  const evidencePath = fieldPath(config.evidence_path, "evidence_ref");
  const currencyPath = fieldPath(config.currency_path, "currency");
  const costPath = fieldPath(config.cost_path, "supplier_cost_atoms");

  return function readReceipt(
    raw: unknown,
    expected: { providerRequestId: string; currency: string },
  ): Receipt | undefined {
    if (
      getField(raw, requestIdPath) !== expected.providerRequestId ||
      getField(raw, currencyPath) !== expected.currency
    )
      return;
    const evidence = getField(raw, evidencePath);
    if (typeof evidence !== "string" || !/^[A-Za-z0-9._:/-]{1,256}$/.test(evidence)) return;
    const status = getField(raw, statusPath);
    const cost = getField(raw, costPath);
    if (status === finalValue && typeof cost === "string" && /^(0|[1-9][0-9]{0,37})$/.test(cost)) {
      return { evidence_ref: evidence, verdict: "FINAL", supplier_cost_atoms: cost };
    }
    if (
      notExecutedValue !== null &&
      status === notExecutedValue &&
      (cost === undefined || cost === null || cost === "0")
    ) {
      return { evidence_ref: evidence, verdict: "NOT_EXECUTED" };
    }
  };
}
