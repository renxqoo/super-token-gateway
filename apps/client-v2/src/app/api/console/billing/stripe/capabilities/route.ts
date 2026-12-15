import {
  consoleReadFailure,
  runConsoleReadRoute,
} from '../../../../../../modules/console/service/server';
import { createStripeService } from '../../../../../../modules/console/billing/server';

export async function GET(request: Request) {
  if (new URL(request.url).search) return consoleReadFailure({ kind: 'validation' });
  return runConsoleReadRoute(request, (read) => createStripeService(read).capabilities());
}
