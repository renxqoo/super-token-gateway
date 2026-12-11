import { eq } from "drizzle-orm";
import { canonical, DomainError } from "@gateway/kernel";
import { channels, type LedgerDrizzle } from "./schema.ts";
import { channelRecord } from "./catalog-records.ts";
import { bumpEpoch } from "./catalog-epoch.ts";
import type { AdapterOverrides } from "./types.ts";

export function recordChannelVerification(
  orm: LedgerDrizzle,
  id: string,
  connectionRevision: number,
  ok: boolean,
) {
  return orm.transaction(async (tx) => {
    const [row] = await tx.select().from(channels).where(eq(channels.id, id)).for("no key update");
    if (!row || row.connectionRevision !== connectionRevision) return undefined;
    const verified = ok ? connectionRevision : null;
    if (row.verifiedConnectionRevision === verified || (!ok && row.state === "ACTIVE")) {
      return { channel: channelRecord(row), epoch: null };
    }
    const [updated] = await tx
      .update(channels)
      .set({ verifiedConnectionRevision: verified })
      .where(eq(channels.id, id))
      .returning();
    return { channel: channelRecord(updated!), epoch: await bumpEpoch(tx) };
  });
}

export function assertChannelConnectionVerified(
  current: typeof channels.$inferSelect | undefined,
  input: {
    expected_connection_revision?: number;
    account_id: string;
    base_url: string;
    secret_ciphertext?: string;
  },
  adapterConfig: AdapterOverrides,
) {
  if (
    !current ||
    input.expected_connection_revision !== current.connectionRevision ||
    current.verifiedConnectionRevision !== current.connectionRevision ||
    input.account_id !== current.accountId ||
    input.base_url !== current.baseUrl ||
    (input.secret_ciphertext !== undefined &&
      input.secret_ciphertext !== current.secretCiphertext) ||
    canonical(adapterConfig) !== canonical(current.adapterConfig)
  ) {
    throw new DomainError(
      "channel_verification_required",
      "Test the current channel connection before enabling it",
    );
  }
}
