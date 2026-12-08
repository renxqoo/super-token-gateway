import { sql } from "drizzle-orm";

export const configuredRouteCount = (operation?: string) => sql<number>`(
        SELECT count(*)::integer FROM public.routes r
        JOIN public.channels ch ON ch.id = r.channel_id
        JOIN public.upstream_accounts a ON a.id = ch.account_id
        WHERE r.model_name = model_catalog.name AND r.enabled AND ch.enabled
          AND r.sync_status = 'SYNCED' AND ch.sync_status = 'SYNCED'
          AND ${operation ? sql`${operation} = ANY(r.operations)` : sql`r.operations && model_catalog.operations`} AND a.state = 'ACTIVE'
      )`;
