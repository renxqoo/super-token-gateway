import {
  consoleReadFailure,
  runConsoleReadRoute,
} from '../../../../modules/console/service/server';
import { createKeysService, parseKeysParameters } from '../../../../modules/console/keys/server';

export async function GET(request: Request) {
  const input = parseKeysParameters(new URL(request.url).searchParams);
  if (!input) return consoleReadFailure({ kind: 'validation' });
  return runConsoleReadRoute(request, (read) => createKeysService(read).list(input));
}
