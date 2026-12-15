import {
  consoleReadFailure,
  runConsoleReadRoute,
} from '../../../../../modules/console/service/server';
import {
  createBillingService,
  parseLedgerParameters,
} from '../../../../../modules/console/billing/server';

export async function GET(request: Request) {
  const input = parseLedgerParameters(new URL(request.url).searchParams);
  if (!input) return consoleReadFailure({ kind: 'validation' });
  return runConsoleReadRoute(request, (read) => createBillingService(read).ledger(input));
}
