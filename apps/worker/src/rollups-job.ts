import { refreshUsageDailyRollups } from "@gateway/billing";
import type { SQL } from "bun";

export type RollupsJobSummary = {
  readonly processedRows: number;
  readonly upsertedBuckets: number;
  readonly hasMore: boolean;
};

export async function runRollupsRefresh(
  db: SQL,
  options?: {
    readonly batchLimit?: number | undefined;
    readonly maxBatches?: number | undefined;
  },
): Promise<RollupsJobSummary> {
  const batchLimit = options?.batchLimit ?? 10_000;
  const maxBatches = options?.maxBatches ?? 5;
  let processedRows = 0;
  let upsertedBuckets = 0;
  let hasMore = false;

  for (let i = 0; i < maxBatches; i++) {
    const res = await refreshUsageDailyRollups(db, batchLimit);
    processedRows += res.processedRows;
    upsertedBuckets += res.upsertedBuckets;
    hasMore = res.hasMore;
    if (!res.hasMore) break;
  }

  return { processedRows, upsertedBuckets, hasMore };
}
