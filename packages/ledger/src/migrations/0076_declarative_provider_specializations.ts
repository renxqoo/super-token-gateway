import type { TransactionSQL } from "bun";
import { repairProviderRevisionDigests } from "./0020_provider_revision_digests.ts";

export async function repairDeclarativeProviderSpecializations(tx: TransactionSQL): Promise<void> {
  await repairProviderRevisionDigests(tx);
}
