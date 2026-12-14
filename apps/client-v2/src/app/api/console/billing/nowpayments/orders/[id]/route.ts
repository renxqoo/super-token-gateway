import { isUuid } from '../../../../../../../lib/validation';
import {
  consoleReadFailure,
  runConsoleReadRoute,
} from '../../../../../../../modules/console/service/server';
import { paymentOrderRead } from '../../../../../../../modules/console/billing/server';

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!isUuid(id) || new URL(request.url).search) return consoleReadFailure({ kind: 'validation' });
  return runConsoleReadRoute(request, (read, owner) => paymentOrderRead(read, owner, id));
}
