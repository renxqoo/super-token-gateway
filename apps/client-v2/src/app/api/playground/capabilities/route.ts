import { isGatewayIssuer } from '../../../../lib/gateway-issuer';
import { isAccountId } from '../../../../lib/validation';
import { runNextAuthenticatedRequest } from '../../../../modules/auth/server';
import {
  errorCode,
  errorStatus,
  readPlaygroundCapabilities,
} from '../../../../modules/playground/server';
import { readPlaygroundPublication } from '../../../playground-publication.server';

export async function GET(request: Request) {
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    Vary: 'Cookie',
    'X-Content-Type-Options': 'nosniff',
  });
  function failure(status: number, code?: string) {
    const safeCode =
      code ?? (status === 400 ? 'invalid_capability_query' : 'playground_capabilities_unavailable');
    headers.set('X-OneAster-Playground-Error', safeCode);
    return Response.json(
      { error: { code: safeCode, message: 'Capability request failed' } },
      { headers, status },
    );
  }
  const owner = request.headers.get('X-OneAster-Owner-ID');
  const issuer = request.headers.get('X-OneAster-Issuer');
  if (!owner || !isAccountId(owner) || !isGatewayIssuer(issuer)) return failure(400);
  const result = await runNextAuthenticatedRequest(async (access) => {
    if (access.user.id !== owner || access.user.issuer !== issuer)
      return { ok: true, data: failure(409) };
    if (request.headers.has('origin') && request.headers.get('origin') !== access.origin)
      return { ok: true, data: failure(403) };
    try {
      return {
        ok: true,
        data: await readPlaygroundCapabilities(request, access, {
          headers,
          readPublication: readPlaygroundPublication,
        }),
      };
    } catch (error) {
      return { ok: true, data: failure(errorStatus(error), errorCode(error)) };
    }
  }, false);
  if (result.ok) return result.data;
  if (result.error.kind === 'unauthenticated') return failure(401);
  return failure(result.error.kind === 'forbidden' ? 403 : 503);
}
