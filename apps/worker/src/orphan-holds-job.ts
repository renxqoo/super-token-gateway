import { reconcileQuotaCache, type QuotaGuard } from "@gateway/billing";
import type { SQL } from "bun";

export type OrphanHoldsSweepSummary = {
  readonly orgsScanned: number;
  readonly holdsSwept: number;
  readonly orgsSynced: number;
  readonly keyBucketsSynced: number;
};

export async function runOrphanHoldsSweep(
  db: SQL,
  quotaGuard: QuotaGuard | null,
  options?: { readonly forceReconcile?: boolean | undefined },
): Promise<OrphanHoldsSweepSummary> {
  if (!quotaGuard) {
    return { orgsScanned: 0, holdsSwept: 0, orgsSynced: 0, keyBucketsSynced: 0 };
  }
  const swept = await quotaGuard.sweepOrphanHolds();
  if (options?.forceReconcile || swept.holdsSwept > 0) {
    const reconciled = await reconcileQuotaCache(db, quotaGuard);
    return {
      orgsScanned: swept.orgsScanned,
      holdsSwept: swept.holdsSwept,
      orgsSynced: reconciled.orgsSynced,
      keyBucketsSynced: reconciled.keyBucketsSynced,
    };
  }
  return {
    orgsScanned: swept.orgsScanned,
    holdsSwept: swept.holdsSwept,
    orgsSynced: 0,
    keyBucketsSynced: 0,
  };
}
