import {
  consoleReadFailure,
  runConsoleReadRoute,
} from '../../../../../modules/console/service/server';
import {
  readSupportReferences,
  parseSupportReferenceParameters,
} from '../../../../../modules/console/support/server';

export async function GET(request: Request) {
  const input = parseSupportReferenceParameters(new URL(request.url).searchParams);
  if (!input) return consoleReadFailure({ kind: 'validation' });
  return runConsoleReadRoute(request, (read) => readSupportReferences(read, input));
}
