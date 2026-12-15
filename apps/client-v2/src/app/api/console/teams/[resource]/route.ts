import {
  consoleReadFailure,
  runConsoleReadRoute,
} from '../../../../../modules/console/service/server';
import { readTeam, teamReadParameters } from '../../../../../modules/console/teams/server';

export async function GET(request: Request, { params }: { params: Promise<{ resource: string }> }) {
  const { resource } = await params;
  const parsed = teamReadParameters(resource, new URL(request.url).searchParams);
  if (!parsed) return consoleReadFailure({ kind: 'validation' });
  return runConsoleReadRoute(request, (read) => readTeam(read, parsed.kind, parsed.input));
}
