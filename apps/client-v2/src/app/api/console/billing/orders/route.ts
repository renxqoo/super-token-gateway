import {
  consoleReadFailure,
  runConsoleReadRoute,
} from '../../../../../modules/console/service/server';
import {
  topupOrdersRead,
  parseOrderParameters,
} from '../../../../../modules/console/billing/server';

export async function GET(request: Request) {
  const input = parseOrderParameters(new URL(request.url).searchParams);
  if (!input) return consoleReadFailure({ kind: 'validation' });
  return runConsoleReadRoute(request, (read, owner) => topupOrdersRead(read, owner, input));
}
