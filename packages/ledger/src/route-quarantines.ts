import type { SQL } from "bun";

export type RouteQuarantineScope = "route" | "channel" | "account";
export type RouteQuarantineReason = "auth_error" | "upstream_quota_depleted" | "model_unavailable";

type QuarantineIdentity = {
  scope: RouteQuarantineScope;
  scope_id: string;
  operation: string;
  reason: RouteQuarantineReason;
};

export type RouteQuarantine = QuarantineIdentity & {
  origin_channel_id: string;
  origin_route_id: string;
  origin_operation: string;
  origin_stream: boolean;
  configuration: string;
  incident_id: string;
  retry_at_ms: number;
  lease_until_ms: number | null;
  probe_target: string | null;
  consecutive_successes: number;
  verified_routes: Record<string, number>;
  resolved_at_ms: number | null;
};

type QuarantineInput = QuarantineIdentity &
  Pick<
    RouteQuarantine,
    "origin_channel_id" | "origin_route_id" | "origin_operation" | "origin_stream" | "configuration"
  > & {
    delay_ms: number;
  };

export function createRouteQuarantineRepository(db: SQL) {
  return {
    list() {
      return db<RouteQuarantine[]>`
        SELECT scope, scope_id, operation, reason, origin_channel_id, origin_route_id,
               origin_operation, origin_stream, configuration, incident_id, verified_routes, probe_target, consecutive_successes,
               (extract(epoch FROM retry_at) * 1000)::float8 AS retry_at_ms,
               (extract(epoch FROM lease_until) * 1000)::float8 AS lease_until_ms,
               (extract(epoch FROM resolved_at) * 1000)::float8 AS resolved_at_ms
        FROM public.route_quarantines
        WHERE resolved_at IS NULL OR resolved_at > now() - interval '60 seconds'
      `;
    },

    async prune() {
      await db`
        DELETE FROM public.route_quarantines
        WHERE resolved_at < now() - interval '1 day'
      `;
    },

    async record(input: QuarantineInput, observedAt: number | null = null) {
      await db`
        INSERT INTO public.route_quarantines (scope, scope_id, operation, reason,
          origin_channel_id, origin_route_id, origin_operation, origin_stream, configuration, observed_at, retry_at)
        VALUES (${input.scope}, ${input.scope_id}::uuid, ${input.operation}, ${input.reason},
          ${input.origin_channel_id}::uuid, ${input.origin_route_id}::uuid, ${input.origin_operation}, ${input.origin_stream},
          ${input.configuration}, COALESCE(to_timestamp(${observedAt}::float8 / 1000), clock_timestamp()),
          clock_timestamp() + ${input.delay_ms}::float8 * interval '1 millisecond')
        ON CONFLICT (scope, scope_id, operation, reason) DO UPDATE
        SET origin_channel_id = EXCLUDED.origin_channel_id, origin_route_id = EXCLUDED.origin_route_id,
            origin_operation = EXCLUDED.origin_operation, origin_stream = EXCLUDED.origin_stream, configuration = EXCLUDED.configuration,
            incident_id = EXCLUDED.incident_id, observed_at = EXCLUDED.observed_at,
            retry_at = CASE WHEN route_quarantines.resolved_at IS NULL
              THEN GREATEST(route_quarantines.retry_at, EXCLUDED.retry_at) ELSE EXCLUDED.retry_at END,
            verified_routes = '{}',
            consecutive_successes = 0, resolved_at = NULL
        WHERE route_quarantines.observed_at < EXCLUDED.observed_at
      `;
    },

    async claim(
      incident: RouteQuarantine,
      target: string,
      intervalMs: number,
      leaseMs: number,
      allowEarly: boolean,
    ) {
      const [row] = await db<{ lease_id: string }[]>`
        UPDATE public.route_quarantines
        SET lease_id = gen_random_uuid(),
            lease_until = clock_timestamp() + ${leaseMs}::float8 * interval '1 millisecond',
            retry_at = clock_timestamp() + ${intervalMs}::float8 * interval '1 millisecond',
            consecutive_successes = CASE WHEN lease_id IS NULL AND probe_target = ${target}
              THEN consecutive_successes ELSE 0 END,
            probe_target = ${target}
        WHERE scope = ${incident.scope} AND scope_id = ${incident.scope_id}::uuid
          AND operation = ${incident.operation} AND reason = ${incident.reason}
          AND incident_id = ${incident.incident_id}::uuid AND resolved_at IS NULL
          AND NOT (verified_routes ? ${target})
          AND (lease_id IS NULL OR lease_until <= clock_timestamp())
          AND ((${allowEarly}::boolean AND probe_target IS DISTINCT FROM ${target}) OR retry_at <= clock_timestamp())
        RETURNING lease_id::text
      `;
      return row?.lease_id;
    },

    async complete(
      incident: RouteQuarantine,
      target: string,
      leaseId: string,
      epoch: number | null,
      threshold: number,
      failureDelayMs: number,
      requiredTargets: string[],
    ) {
      const [row] = await db<{ recovered: boolean }[]>`
        WITH claimed AS (
          SELECT consecutive_successes,
                 CASE WHEN ${epoch}::bigint IS NULL THEN false
                      ELSE public.route_quarantine_epoch_matches(${epoch}::bigint) END AS successful
          FROM public.route_quarantines
          WHERE scope = ${incident.scope} AND scope_id = ${incident.scope_id}::uuid
            AND operation = ${incident.operation} AND reason = ${incident.reason}
            AND incident_id = ${incident.incident_id}::uuid AND lease_id = ${leaseId}::uuid
            AND probe_target = ${target} AND lease_until > clock_timestamp()
          FOR UPDATE
        ), result AS (
          SELECT successful, successful AND consecutive_successes + 1 >= ${threshold}::integer AS recovered
          FROM claimed
        )
        UPDATE public.route_quarantines q
        SET lease_id = NULL, lease_until = NULL,
            consecutive_successes = CASE WHEN result.successful AND NOT result.recovered
              THEN q.consecutive_successes + 1 ELSE 0 END,
            retry_at = CASE WHEN result.successful THEN q.retry_at
              ELSE GREATEST(q.retry_at, clock_timestamp() + ${failureDelayMs}::float8 * interval '1 millisecond') END,
            verified_routes = CASE WHEN result.recovered THEN q.verified_routes ||
              jsonb_build_object(${target}::text, (extract(epoch FROM clock_timestamp()) * 1000)::float8)
              ELSE q.verified_routes END,
            resolved_at = CASE WHEN result.recovered AND (
              q.scope = 'route' OR NOT EXISTS (
                SELECT 1 FROM jsonb_array_elements_text(${JSON.stringify(requiredTargets)}::text::jsonb) AS required(key)
                WHERE required.key <> ${target} AND NOT (q.verified_routes ? required.key)
              )
            ) THEN clock_timestamp()
              ELSE q.resolved_at END
        FROM result
        WHERE q.scope = ${incident.scope} AND q.scope_id = ${incident.scope_id}::uuid
          AND q.operation = ${incident.operation} AND q.reason = ${incident.reason}
        RETURNING result.recovered
      `;
      return row?.recovered === true;
    },
  };
}
