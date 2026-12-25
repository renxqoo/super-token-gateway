import { refreshUsageDailyRollups } from "@gateway/billing";
import type { SQL } from "bun";

export type RollupsJobSummary = {
  readonly processedRows: number;
  readonly upsertedBuckets: number;
  readonly batches: number;
  readonly hasMore: boolean;
};

export type RollupsJobOptions = {
  readonly batchLimit?: number | undefined;
  readonly maxBatches?: number | undefined;
  readonly maxWallMs?: number | undefined;
};

export async function runRollupsRefresh(
  db: SQL,
  options?: RollupsJobOptions,
): Promise<RollupsJobSummary> {
  const batchLimit = options?.batchLimit ?? 10_000;
  const maxBatches = Math.max(1, Math.trunc(options?.maxBatches ?? 100));
  const maxWallMs = Math.max(1, Math.trunc(options?.maxWallMs ?? 5_000));
  const started = performance.now();
  let processedRows = 0;
  let upsertedBuckets = 0;
  let batches = 0;
  let hasMore = false;

  while (batches < maxBatches && (batches === 0 || performance.now() - started < maxWallMs)) {
    const res = await refreshUsageDailyRollups(db, batchLimit);
    batches += 1;
    processedRows += res.processedRows;
    upsertedBuckets += res.upsertedBuckets;
    hasMore = res.hasMore;
    if (!res.hasMore) break;
  }

  return { processedRows, upsertedBuckets, batches, hasMore };
}
