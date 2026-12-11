import type { Operation } from "@gateway/ai/values";
import { sql, type SQL } from "drizzle-orm";

function configuredRoutes(operation?: string | SQL) {
  return sql`FROM public.routes r
        JOIN public.channels ch ON ch.id = r.channel_id
        JOIN public.upstream_accounts a ON a.id = ch.account_id
        WHERE r.model_name = model_catalog.name AND r.enabled AND ch.state = 'ACTIVE'
          AND r.sync_status = 'SYNCED' AND ch.sync_status = 'SYNCED'
          AND ${operation ? sql`${operation} = ANY(COALESCE(r.operation_allowlist, model_catalog.operations))` : sql`COALESCE(r.operation_allowlist, model_catalog.operations) && model_catalog.operations`} AND a.state = 'ACTIVE'
  `;
}

export const configuredRouteCount = (operation?: string) => sql<number>`(
  SELECT count(*)::integer ${configuredRoutes(operation)}
)`;

export const configuredModelOperations = sql<Operation[]>`ARRAY(
  SELECT candidate.operation FROM unnest(model_catalog.operations) WITH ORDINALITY AS candidate(operation, position)
  WHERE EXISTS (SELECT 1 ${configuredRoutes(sql`candidate.operation`)})
  ORDER BY candidate.position
)`;
