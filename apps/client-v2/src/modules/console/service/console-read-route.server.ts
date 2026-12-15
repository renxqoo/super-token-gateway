import 'server-only';
import type { AuthError, AuthResult } from '../../auth';
import { readAuthConfig, runNextAuthenticatedRequest } from '../../auth/server';
import { isGatewayIssuer } from '../../../lib/gateway-issuer';
import { createConsoleRequest } from './create-console-request.server';
import type { ConsoleOwner, ConsoleRequest } from './console-contract';
import { requestLanguage } from '../../../lib/request-language.server';

export const consoleReadResponseHeaders = {
  'Cache-Control': 'private, no-store',
  Vary: 'Cookie',
  'X-Content-Type-Options': 'nosniff',
};

export function consoleReadFailure(error: AuthError) {
  const { httpStatus } = error;
  const status =
    typeof httpStatus === 'number' &&
    Number.isInteger(httpStatus) &&
    httpStatus >= 400 &&
    httpStatus <= 599
      ? httpStatus
      : errorStatus(error.kind);
  return Response.json({ ok: false, error }, { status, headers: consoleReadResponseHeaders });
}

const ownerIdPattern =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[1-9][0-9]{0,18})$/i;

export function consoleRouteOwner(request: Request): ConsoleOwner | null {
  const id = request.headers.get('X-OneAster-Owner');
  const issuer = request.headers.get('X-OneAster-Issuer') ?? undefined;
  return id && ownerIdPattern.test(id) && (issuer === undefined || isGatewayIssuer(issuer))
    ? { id, issuer }
    : null;
}

export async function runConsoleReadRoute<T>(
  request: Request,
  operation: (read: ConsoleRequest, owner: ConsoleOwner) => Promise<AuthResult<T>>,
  { requireOrigin = false }: { requireOrigin?: boolean } = {},
) {
  const owner = consoleRouteOwner(request);
  if (!owner) return consoleReadFailure({ kind: 'validation' });
  if (request.signal.aborted) return consoleReadFailure({ kind: 'aborted' });
  const configuration = readAuthConfig();
  if (!configuration.ok) return consoleReadFailure(configuration.error);
  const origin = request.headers.get('origin');
  if ((origin !== null || requireOrigin) && origin !== configuration.data.appOrigin)
    return consoleReadFailure({ kind: 'forbidden', upstreamCode: 'origin_denied' });
  const result = await runNextAuthenticatedRequest(async (access) => {
    if (request.signal.aborted) return { ok: false, error: { kind: 'aborted' } };
    if (owner.id !== access.user.id || owner.issuer !== access.user.issuer)
      return { ok: false, error: { kind: 'session-changed' } };
    return operation(
      createConsoleRequest({
        ...access,
        origin: origin ?? undefined,
        signal: request.signal,
        locale: requestLanguage(request.headers),
      }),
      owner,
    );
  });
  if (request.signal.aborted) return consoleReadFailure({ kind: 'aborted' });
  return result.ok
    ? Response.json(result, { headers: consoleReadResponseHeaders })
    : consoleReadFailure(result.error);
}

function errorStatus(kind: AuthError['kind']) {
  if (kind === 'validation') return 400;
  if (kind === 'unauthenticated') return 401;
  if (kind === 'forbidden' || kind === 'session-changed') return 403;
  if (kind === 'rate-limited') return 429;
  if (kind === 'timeout') return 504;
  if (kind === 'network' || kind === 'configuration') return 503;
  return 502;
}
