import {
  type HydratedOrgBalance,
  type LockedWallet,
  type QuotaGuard,
  lockWalletsAsc,
  readOrgBalancesInTx,
  syncBalanceSnapshots,
} from "@gateway/billing";
import type { SQL } from "bun";
import { failPayment } from "./types.ts";

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class RelockRetryError extends Error {
  constructor(public readonly additionalOrgIds: readonly string[]) {
    super("RelockRetry");
  }
}

export async function withLockedWallets<T>(
  db: SQL,
  quotaGuard: QuotaGuard | null,
  initialOrgIds: readonly string[],
  callback: (
    tx: SQL,
    lockedWallets: Map<string, LockedWallet>,
  ) => Promise<{ value: T; touchedOrgIds: readonly string[] }>,
): Promise<{ value: T; snapshots: HydratedOrgBalance[] }> {
  let orgIds = [...initialOrgIds];
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const committed = await db.begin("isolation level read committed", async (tx) => {
        const lockedWallets = await lockWalletsAsc(tx, orgIds);
        const result = await callback(tx, lockedWallets);
        const snapshots =
          result.touchedOrgIds.length > 0
            ? await readOrgBalancesInTx(tx, result.touchedOrgIds)
            : [];
        return { value: result.value, snapshots };
      });
      await syncBalanceSnapshots(quotaGuard, committed.snapshots);
      return committed;
    } catch (error) {
      if (!(error instanceof RelockRetryError)) throw error;
      orgIds = [...new Set([...orgIds, ...error.additionalOrgIds])];
    }
  }
  failPayment("RELOCK_EXHAUSTED", "Exceeded wallet relock retries", 409);
}
