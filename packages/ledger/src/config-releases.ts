import type { SQL } from "bun";
import { DomainError } from "@gateway/kernel";

const nodeAckExpirySeconds = 6;

type ReleaseScope =
  { kind: "PLUGIN"; model_name: null } | { kind: "ROUTE" | "MODEL"; model_name: string };

export type ConfigReleaseRecord<Change> = {
  id: string;
  actor: string;
  request_digest: string;
  config_epoch: number;
  expected_nodes: string[];
  changes: Change[];
  rollback_of: string | null;
};

type ReleaseIdentity = Pick<ConfigReleaseRecord<unknown>, "id" | "actor" | "request_digest">;

export function createGatewayConfigNodeRepository(db: SQL) {
  return {
    async report(nodeId: string, epoch: number, observedEpochs: number[]): Promise<void> {
      await db`
        WITH node AS (
          INSERT INTO public.gateway_config_nodes (id, applied_epoch)
          VALUES (${nodeId}, ${epoch})
          ON CONFLICT (id) DO UPDATE SET
            applied_epoch = GREATEST(gateway_config_nodes.applied_epoch, EXCLUDED.applied_epoch),
            last_seen_at = clock_timestamp()
          RETURNING id
        )
        INSERT INTO public.config_release_acks (config_epoch, node_id)
        SELECT r.config_epoch, node.id FROM public.config_releases r CROSS JOIN node
        WHERE r.config_epoch = ANY(ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(observedEpochs)}::text::jsonb)::bigint))
        ON CONFLICT DO NOTHING
      `;
    },

    async stop(nodeId: string): Promise<void> {
      await db`UPDATE public.gateway_config_nodes SET stopped_at = clock_timestamp() WHERE id = ${nodeId}`;
    },

    async pruneStaleNodes(olderThanHours = 24): Promise<number> {
      const rows = await db<{ id: string }[]>`
        DELETE FROM public.gateway_config_nodes n
        WHERE (n.stopped_at IS NOT NULL OR n.last_seen_at < clock_timestamp() - ${olderThanHours} * interval '1 hour')
          AND NOT EXISTS (
            SELECT 1 FROM public.config_release_acks a WHERE a.node_id = n.id
          )
          AND NOT EXISTS (
            SELECT 1 FROM public.config_releases r WHERE n.id = ANY(r.expected_nodes)
          )
        RETURNING n.id
      `;
      return rows.length;
    },
  };
}

export function createConfigReleaseStore<Change>(
  db: SQL,
  scope: ReleaseScope,
  conflictCode: string,
) {
  function conflict(message: string): never {
    throw new DomainError(conflictCode, message);
  }

  async function get(id: string, conn: SQL = db): Promise<ConfigReleaseRecord<Change> | null> {
    const [row] = await conn<ConfigReleaseRecord<Change>[]>`
      SELECT id, actor, request_digest, config_epoch, expected_nodes, changes, rollback_of
      FROM public.config_releases
      WHERE id = ${id} AND kind = ${scope.kind} AND model_name IS NOT DISTINCT FROM ${scope.model_name}::text
    `;
    return row ? { ...row, config_epoch: Number(row.config_epoch) } : null;
  }

  return {
    get,

    async lockAndReplay(tx: SQL, input: ReleaseIdentity) {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${input.id}, 671014))`;
      const previous = await get(input.id, tx);
      if (
        previous &&
        (previous.actor !== input.actor || previous.request_digest !== input.request_digest)
      ) {
        conflict("Release identifier already belongs to another request");
      }
      return previous;
    },

    async record(
      tx: SQL,
      input: ReleaseIdentity & {
        expected_epoch: number;
        expected_lineage?: string;
        changes: Change[];
        rollback_of: string | null;
      },
    ): Promise<ConfigReleaseRecord<Change>> {
      const [epoch] = await tx`
        UPDATE public.config_epoch SET version = version + 1, updated_at = now()
        WHERE id = 1 AND version = ${input.expected_epoch}
          AND lineage_token = COALESCE(${input.expected_lineage ?? null}::uuid, lineage_token)
        RETURNING version
      `;
      if (!epoch) conflict("Configuration epoch changed. Validate against the current epoch.");
      const roster = await tx<{ id: string }[]>`
        SELECT id FROM public.gateway_config_nodes WHERE stopped_at IS NULL
          AND last_seen_at >= clock_timestamp() - ${nodeAckExpirySeconds} * interval '1 second'
        ORDER BY id
      `;
      const record = {
        id: input.id,
        actor: input.actor,
        request_digest: input.request_digest,
        config_epoch: Number(epoch.version),
        expected_nodes: roster.map(({ id }) => id),
        changes: input.changes,
        rollback_of: input.rollback_of,
      };
      const [inserted] = await tx`
        INSERT INTO public.config_releases
          (id, actor, request_digest, config_epoch, expected_nodes, changes, rollback_of, kind, model_name)
        VALUES (
          ${record.id}, ${record.actor}, ${record.request_digest}, ${record.config_epoch},
          ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(record.expected_nodes)}::text::jsonb)::uuid),
          ${JSON.stringify(record.changes)}::text::jsonb, ${record.rollback_of}, ${scope.kind}, ${scope.model_name}
        )
        ON CONFLICT (id) DO NOTHING RETURNING id
      `;
      if (!inserted) conflict("Release identifier already belongs to another request");
      return record;
    },

    async confirmations(release: ConfigReleaseRecord<Change>) {
      return db`
        SELECT n.id AS node_id, n.applied_epoch::float8 AS applied_epoch, n.last_seen_at, n.stopped_at, a.applied_at,
          CASE
            WHEN a.applied_at IS NOT NULL THEN 'APPLIED'
            WHEN n.applied_epoch > ${release.config_epoch} THEN 'SUPERSEDED'
            WHEN n.stopped_at IS NOT NULL
              OR n.last_seen_at < clock_timestamp() - ${nodeAckExpirySeconds} * interval '1 second'
              THEN 'OFFLINE'
            ELSE 'PENDING'
          END AS status
        FROM public.gateway_config_nodes n
        LEFT JOIN public.config_release_acks a ON a.node_id = n.id AND a.config_epoch = ${release.config_epoch}
        WHERE n.id = ANY(ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(release.expected_nodes)}::text::jsonb)::uuid))
        ORDER BY n.id
      `;
    },
  };
}

export type ConfigReleaseKind = "PLUGIN" | "ROUTE" | "MODEL";

export type ConfigReleaseHistoryItem = {
  id: string;
  kind: ConfigReleaseKind;
  model_name: string | null;
  actor: string;
  config_epoch: number;
  expected_nodes: string[];
  changes: unknown[];
  rollback_of: string | null;
  created_at: string;
  ack_summary: {
    expected_count: number;
    applied_count: number;
    superseded_count: number;
    pending_count: number;
    offline_count: number;
  };
};

export async function listConfigReleases(
  db: SQL,
  input: {
    kind?: ConfigReleaseKind | undefined;
    model_name?: string | undefined;
    limit?: number | undefined;
    offset?: number | undefined;
  } = {},
): Promise<{ items: ConfigReleaseHistoryItem[]; total: number; limit: number; offset: number }> {
  const limit = Math.min(200, Math.max(1, input.limit ?? 50));
  const offset = Math.max(0, input.offset ?? 0);
  const kind = input.kind ?? null;
  const modelName = input.model_name ?? null;

  const [rows, countRows] = await Promise.all([
    db<
      {
        id: string;
        kind: ConfigReleaseKind;
        model_name: string | null;
        actor: string;
        config_epoch: string | number;
        expected_nodes: string[] | null;
        changes: unknown[] | null;
        rollback_of: string | null;
        created_at: string;
        applied_count: number;
        superseded_count: number;
        pending_count: number;
        offline_count: number;
      }[]
    >`
      SELECT
        r.id::text AS id,
        r.kind,
        r.model_name,
        r.actor,
        r.config_epoch::float8 AS config_epoch,
        r.expected_nodes::text[] AS expected_nodes,
        r.changes,
        r.rollback_of::text AS rollback_of,
        to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
        coalesce(acks.applied_count, 0)::int AS applied_count,
        coalesce(acks.superseded_count, 0)::int AS superseded_count,
        coalesce(acks.pending_count, 0)::int AS pending_count,
        coalesce(acks.offline_count, 0)::int AS offline_count
      FROM public.config_releases r
      LEFT JOIN LATERAL (
        SELECT
          count(*) FILTER (WHERE a.applied_at IS NOT NULL)::int AS applied_count,
          count(*) FILTER (WHERE a.applied_at IS NULL AND n.applied_epoch > r.config_epoch)::int AS superseded_count,
          count(*) FILTER (
            WHERE a.applied_at IS NULL
              AND (n.applied_epoch IS NULL OR n.applied_epoch <= r.config_epoch)
              AND (n.id IS NULL OR n.stopped_at IS NOT NULL OR n.last_seen_at < clock_timestamp() - ${nodeAckExpirySeconds} * interval '1 second')
          )::int AS offline_count,
          count(*) FILTER (
            WHERE a.applied_at IS NULL
              AND n.id IS NOT NULL
              AND n.applied_epoch <= r.config_epoch
              AND n.stopped_at IS NULL
              AND n.last_seen_at >= clock_timestamp() - ${nodeAckExpirySeconds} * interval '1 second'
          )::int AS pending_count
        FROM unnest(r.expected_nodes) AS expected_node_id
        LEFT JOIN public.gateway_config_nodes n ON n.id = expected_node_id
        LEFT JOIN public.config_release_acks a ON a.node_id = expected_node_id AND a.config_epoch = r.config_epoch
      ) acks ON true
      WHERE (${kind}::text IS NULL OR r.kind = ${kind}::text)
        AND (${modelName}::text IS NULL OR r.model_name = ${modelName}::text)
      ORDER BY r.config_epoch DESC, r.created_at DESC, r.id DESC
      LIMIT ${limit} OFFSET ${offset}
    `,
    db<{ total: number }[]>`
      SELECT count(*)::int AS total
      FROM public.config_releases r
      WHERE (${kind}::text IS NULL OR r.kind = ${kind}::text)
        AND (${modelName}::text IS NULL OR r.model_name = ${modelName}::text)
    `,
  ]);

  return {
    items: rows.map((row) => {
      const expectedNodes = Array.isArray(row.expected_nodes) ? row.expected_nodes : [];
      return {
        id: row.id,
        kind: row.kind,
        model_name: row.model_name,
        actor: row.actor,
        config_epoch: Number(row.config_epoch),
        expected_nodes: expectedNodes,
        changes: Array.isArray(row.changes) ? row.changes : [],
        rollback_of: row.rollback_of,
        created_at: row.created_at,
        ack_summary: {
          expected_count: expectedNodes.length,
          applied_count: Number(row.applied_count),
          superseded_count: Number(row.superseded_count),
          pending_count: Number(row.pending_count),
          offline_count: Number(row.offline_count),
        },
      };
    }),
    total: Number(countRows[0]?.total ?? 0),
    limit,
    offset,
  };
}
