import {
  consoleReadFailure,
  runConsoleReadRoute,
} from '../../../../../modules/console/service/server';
import {
  createSupportService,
  parseSupportListParameters,
} from '../../../../../modules/console/support/server';

export async function GET(request: Request) {
  const input = parseSupportListParameters(new URL(request.url).searchParams);
  if (!input) return consoleReadFailure({ kind: 'validation' });
  return runConsoleReadRoute(request, (read) =>
    createSupportService(read, input.mode).list(input.query),
  );
}
