import { eq, sql } from "drizzle-orm";
import { canonical } from "@gateway/kernel";
import type { PluginRecord } from "./types.ts";
import { configEpoch, type LedgerDrizzle } from "./schema.ts";

export function catalogDigest(value: string | Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(value).digest("hex");
}

export function pluginRegistrationDigest(
  fields: Pick<
    PluginRecord,
    "name" | "version" | "capability" | "kind" | "webhook_config" | "provider_config" | "manifest"
  >,
): string {
  const { name, version, capability, kind, webhook_config, provider_config, manifest } = fields;
  return catalogDigest(
    canonical({ name, version, capability, kind, webhook_config, provider_config, manifest }),
  );
}

export async function bumpEpoch(tx: Pick<LedgerDrizzle, "update">): Promise<number> {
  const rows = await tx
    .update(configEpoch)
    .set({
      version: sql`${configEpoch.version} + 1`,
      updatedAt: sql`now()`,
    })
    .where(eq(configEpoch.id, 1))
    .returning({ version: configEpoch.version });
  return rows[0]!.version;
}
