import {
  consoleReadFailure,
  runConsoleReadRoute,
} from '../../../../modules/console/service/server';
import {
  createAnalyticsService,
  parseAnalyticsParameters,
} from '../../../../modules/console/analytics/server';

export async function GET(request: Request) {
  const parameters = new URL(request.url).searchParams;
  const views = parameters.getAll('view');
  if (views.length > 1 || (views.length === 1 && views[0] !== 'logs'))
    return consoleReadFailure({ kind: 'validation' });
  parameters.delete('view');
  const input = parseAnalyticsParameters(parameters);
  if (!input) return consoleReadFailure({ kind: 'validation' });
  if (views.length === 1)
    return runConsoleReadRoute(request, (read) => createAnalyticsService(read).loadPage(input));
  return runConsoleReadRoute(request, (read) => createAnalyticsService(read).load(input));
}
