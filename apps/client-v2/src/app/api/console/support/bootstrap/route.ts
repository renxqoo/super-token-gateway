import {
  consoleReadFailure,
  runConsoleReadRoute,
} from '../../../../../modules/console/service/server';
import {
  createSupportService,
  parseSupportBootstrapParameters,
} from '../../../../../modules/console/support/server';

export async function GET(request: Request) {
  if (!parseSupportBootstrapParameters(new URL(request.url).searchParams))
    return consoleReadFailure({ kind: 'validation' });
  return runConsoleReadRoute(request, (read) => createSupportService(read).bootstrap());
}
