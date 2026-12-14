import {
  consoleReadFailure,
  runConsoleReadRoute,
} from '../../../../../../modules/console/service/server';
import {
  createSupportService,
  parseSupportDetailParameters,
} from '../../../../../../modules/console/support/server';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const input = parseSupportDetailParameters(new URL(request.url).searchParams, id);
  if (!input) return consoleReadFailure({ kind: 'validation' });
  return runConsoleReadRoute(request, (read) =>
    createSupportService(read, input.mode).read(input.id, input.page),
  );
}
