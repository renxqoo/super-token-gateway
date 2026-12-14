import {
  consoleReadFailure,
  runConsoleReadRoute,
} from '../../../../../modules/console/service/server';
import { createBillingService } from '../../../../../modules/console/billing/server';

export async function GET(request: Request) {
  if (new URL(request.url).search) return consoleReadFailure({ kind: 'validation' });
  return runConsoleReadRoute(request, async (read, owner) => {
    const result = await createBillingService(read).wallet();
    return result.ok && result.data.userId !== owner.id
      ? { ok: false, error: { kind: 'session-changed' } }
      : result;
  });
}
