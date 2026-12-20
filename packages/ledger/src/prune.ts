import type { SQL } from "bun";

export type PruneLedgerHotTablesOptions = {
  settledHoldCutoff: Date | null;
  outboxCutoff: Date | null;
  requestLogCutoff: Date | null;
  batchLimit?: number;
};

export type PruneLedgerHotTablesResult = {
  pruned_holds: number;
  pruned_outbox: number;
  pruned_request_logs: number;
};

function toIsoCutoff(value: Date | null, label: string): string | null {
  if (value === null) return null;
  const ms = value.getTime();
  if (!Number.isFinite(ms)) throw new Error(`${label} must be a valid Date`);
  return value.toISOString();
}

export async function pruneLedgerHotTables(
  db: SQL,
  options: PruneLedgerHotTablesOptions,
): Promise<PruneLedgerHotTablesResult> {
  const batchLimit = options.batchLimit ?? 5000;
  if (!Number.isSafeInteger(batchLimit) || batchLimit < 1 || batchLimit > 50_000) {
    throw new Error("batchLimit must be an integer between 1 and 50000");
  }
  const settledHoldCutoff = toIsoCutoff(options.settledHoldCutoff, "settledHoldCutoff");
  const outboxCutoff = toIsoCutoff(options.outboxCutoff, "outboxCutoff");
  const requestLogCutoff = toIsoCutoff(options.requestLogCutoff, "requestLogCutoff");
  const [row] = await db<{ res: PruneLedgerHotTablesResult | string }[]>`
    SELECT public.prune_ledger_hot_tables(
      ${settledHoldCutoff}::timestamptz,
      ${outboxCutoff}::timestamptz,
      ${requestLogCutoff}::timestamptz,
      ${batchLimit}::integer
    ) AS res
  `;
  const parsed =
    typeof row?.res === "string"
      ? (JSON.parse(row.res) as Partial<PruneLedgerHotTablesResult>)
      : row?.res;
  return {
    pruned_holds: Number(parsed?.pruned_holds ?? 0),
    pruned_outbox: Number(parsed?.pruned_outbox ?? 0),
    pruned_request_logs: Number(parsed?.pruned_request_logs ?? 0),
  };
}
