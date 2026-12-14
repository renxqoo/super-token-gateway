import type { RequestRecord } from './core-analytics-contract';

export type DiagnosticRecord = RequestRecord & {
  diagnostics?: {
    outcome?: 'success' | 'error';
    errorCode?: string;
    reason?: string;
    firstTokenMs?: number;
    cacheHit?: boolean;
    key?: { id: string; name: string };
    service?: { health?: string; availability?: number };
  };
};

function mean(values: readonly (number | null | undefined)[]) {
  let sum = 0;
  for (const value of values) {
    if (value == null) return null;
    sum += value;
  }
  return values.length > 0 ? sum / values.length : null;
}

function sumIntegers(
  items: readonly DiagnosticRecord[],
  field: 'inputTokens' | 'outputTokens' | 'chargeMicro',
) {
  let total = 0n;
  for (const item of items) {
    const value = item[field];
    if (value === null) return null;
    total += BigInt(value);
  }
  return items.length > 0 ? total : null;
}

export function summarizeDiagnostics(items: readonly DiagnosticRecord[]) {
  return {
    mean: mean(items.map((item) => item.durationMs)),
    firstToken: mean(items.map((item) => item.diagnostics?.firstTokenMs)),
    success: mean(
      items.map(({ diagnostics }) =>
        diagnostics?.outcome ? Number(diagnostics.outcome === 'success') : null,
      ),
    ),
    cache: mean(
      items.map(({ diagnostics }) =>
        diagnostics?.cacheHit == null ? null : Number(diagnostics.cacheHit),
      ),
    ),
    input: sumIntegers(items, 'inputTokens'),
    output: sumIntegers(items, 'outputTokens'),
    charge: sumIntegers(items, 'chargeMicro'),
  };
}

export function groupDiagnosticsByModel(items: readonly DiagnosticRecord[]) {
  const groups = new Map<string, DiagnosticRecord[]>();
  for (const item of items) {
    const { model } = item;
    if (model === null) continue;
    const group = groups.get(model);
    if (group) group.push(item);
    else groups.set(model, [item]);
  }
  return Array.from(groups, ([model, rows]) => ({
    model,
    service: rows.find((row) => row.diagnostics?.service)?.diagnostics?.service,
    requests: rows.length,
    ...summarizeDiagnostics(rows),
  })).toSorted((left, right) => right.requests - left.requests);
}

export function filterDiagnostics(
  items: readonly DiagnosticRecord[],
  { search, status, model }: { search: string; status: string; model?: string },
) {
  const needle = search.trim().toLowerCase();
  return items.filter((item) => {
    const details = item.diagnostics;
    if (status !== 'all' && details?.outcome !== status) return false;
    if (model !== undefined && item.model !== model) return false;
    return (
      !needle ||
      [item.requestId, item.model, details?.errorCode, details?.reason, details?.key?.name].some(
        (value) => value?.toLowerCase().includes(needle),
      )
    );
  });
}
