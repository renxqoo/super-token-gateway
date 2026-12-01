import type { TransactionSQL } from "bun";
import { pluginRegistrationDigest } from "../catalog-epoch.ts";
type MigratedRevision = Parameters<typeof pluginRegistrationDigest>[0] & {
  id: string;
  digest: string;
};

export async function repairProviderRevisionDigests(tx: TransactionSQL): Promise<void> {
  let cursor: string | null = null;
  let changed = false;
  for (;;) {
    const rows: MigratedRevision[] = await tx`
      SELECT p.id, p.digest, p.name, p.version, p.capability, p.kind, p.webhook_config, p.provider_config, p.manifest
      FROM public.provider_revision_replacements r JOIN public.plugins p ON p.id = r.new_id
      WHERE NOT p.builtin AND p.kind = 'DECLARATIVE' AND (${cursor}::uuid IS NULL OR p.id > ${cursor}::uuid)
      ORDER BY p.id LIMIT 64`;
    if (!rows.length) break;
    for (const row of rows) {
      const digest = pluginRegistrationDigest(row);
      if (digest === row.digest) continue;
      if (!changed) {
        await tx`ALTER TABLE public.plugins DISABLE TRIGGER plugins_immutable_revision`;
        changed = true;
      }
      await tx`UPDATE public.plugins SET digest = ${digest} WHERE id = ${row.id}::uuid`;
    }
    cursor = rows.at(-1)!.id;
  }
  if (changed) {
    await tx`ALTER TABLE public.plugins ENABLE TRIGGER plugins_immutable_revision`;
    await tx`UPDATE public.config_epoch SET version = version + 1, updated_at = now() WHERE id = 1`;
  }
}
