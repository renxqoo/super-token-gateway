import type { SQL } from "bun";
import { canonical } from "@gateway/kernel";
import { catalogDigest } from "../catalog-epoch.ts";

export async function migrateRouteAllowlistDigests(tx: SQL): Promise<void> {
  const definitions = await tx<
    {
      id: string;
      source_revision: number;
      before: Record<string, unknown>;
      after: Record<string, unknown>;
    }[]
  >`
    SELECT r.id, previous.source_revision, previous.definition AS before,
      jsonb_build_object('route',
        to_jsonb(r) - ARRAY['priority', 'weight', 'source_revision', 'managed_by_release'],
        'channel_revision', c.config_revision,
        'effective_operations', COALESCE(r.operation_allowlist, m.operations)) AS after
    FROM pg_temp.route_allowlist_migration previous
    JOIN public.routes r ON r.id = previous.id
    JOIN public.channels c ON c.id = r.channel_id
    JOIN public.models m ON m.name = r.model_name
  `;
  if (!definitions.length) return;
  const digests = definitions.map(({ id, source_revision, before, after }) => ({
    id,
    source_revision,
    old_digest: catalogDigest(canonical(before)),
    new_digest: catalogDigest(canonical(after)),
  }));
  await tx`
    WITH digests AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(digests)}::text::jsonb)
        AS digest(id text, source_revision integer, old_digest text, new_digest text)
    ), converted AS (
      SELECT release.id, jsonb_agg(
        CASE WHEN digest.id IS NOT NULL
          THEN jsonb_set(entry.change, '{definition_digest}', to_jsonb(digest.new_digest))
          ELSE entry.change
        END ORDER BY entry.position
      ) AS changes
      FROM public.config_releases release
      CROSS JOIN LATERAL jsonb_array_elements(release.changes) WITH ORDINALITY AS entry(change, position)
      LEFT JOIN digests digest ON digest.id = entry.change #>> '{after,id}'
        AND digest.source_revision::text = entry.change #>> '{after,source_revision}'
        AND digest.old_digest = entry.change->>'definition_digest'
      WHERE release.kind = 'ROUTE'
      GROUP BY release.id
      HAVING bool_or(digest.id IS NOT NULL)
    )
    UPDATE public.config_releases release SET changes = converted.changes
    FROM converted WHERE release.id = converted.id
  `;
}
