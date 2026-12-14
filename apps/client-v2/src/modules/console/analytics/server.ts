import 'server-only';
export { createAnalyticsService } from './service/create-analytics-service.server';
export { exportRequests } from './service/export-requests.server';
export {
  canFilterDashboardModel,
  defaultAnalyticsQuery,
  validateAnalyticsQuery,
} from './core-analytics-query';

import { runConsoleQuery, type ConsoleOwner } from '../service/server';
import type { AnalyticsInitial } from './query';
import type { AnalyticsQuery } from './core-analytics-contract';
import { createAnalyticsService } from './service/create-analytics-service.server';
export { parseAnalyticsParameters } from './core-analytics-query';

export async function readAnalytics(
  owner: ConsoleOwner,
  query: AnalyticsQuery,
): Promise<AnalyticsInitial> {
  const result = await runConsoleQuery(
    (request) => createAnalyticsService(request).load(query),
    false,
    owner,
  );
  return { owner, query, result, dataUpdatedAt: Date.now() };
}
