import {
  consoleReadFailure,
  runConsoleReadRoute,
} from '../../../../modules/console/service/server';
import { createKeysService } from '../../../../modules/console/keys/server';

export async function GET(request: Request) {
  if (new URL(request.url).search) return consoleReadFailure({ kind: 'validation' });
  return runConsoleReadRoute(request, (read) => createKeysService(read).models());
}
