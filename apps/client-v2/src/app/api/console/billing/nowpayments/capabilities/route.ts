import {
  consoleReadFailure,
  runConsoleReadRoute,
} from '../../../../../../modules/console/service/server';
import { createPaymentService } from '../../../../../../modules/console/billing/server';

export async function GET(request: Request) {
  if (new URL(request.url).search) return consoleReadFailure({ kind: 'validation' });
  return runConsoleReadRoute(request, (read) => createPaymentService(read).capabilities());
}
