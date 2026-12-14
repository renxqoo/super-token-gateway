import type { AuthError } from '../../../../../modules/auth';
import { readGatewayBaseURL } from '../../../../../lib/gateway-url';
import { isAccountId } from '../../../../../lib/validation';
import { runNextAuthenticatedRequest } from '../../../../../modules/auth/server';
import {
  exportRequests,
  validateAnalyticsQuery,
} from '../../../../../modules/console/analytics/server';

function errorStatus(error: AuthError) {
  if (error.httpStatus === 413) return 413;
  if (error.kind === 'unauthenticated') return 401;
  if (error.kind === 'forbidden' || error.kind === 'session-changed') return 403;
  if (error.kind === 'rate-limited') return 429;
  if (error.kind === 'business' || error.kind === 'validation') return 400;
  return 502;
}
function validParameters(parameters: URLSearchParams) {
  const allowed = ['from', 'to', 'model', 'owner', 'issuer'];
  return Array.from(parameters.keys()).every(
    (name) =>
      allowed.includes(name) && parameters.getAll(name).length === 1 && parameters.get(name),
  );
}
export async function GET(request: Request) {
  const parameters = new URL(request.url).searchParams;
  const noStore = { 'Cache-Control': 'no-store' };
  if (!validParameters(parameters))
    return Response.json({ error: 'Invalid export filters' }, { status: 400, headers: noStore });
  const owner = parameters.get('owner');
  const issuer = parameters.get('issuer');
  if (!owner || !isAccountId(owner) || !issuer || readGatewayBaseURL(issuer) !== issuer)
    return Response.json({ error: 'Invalid account' }, { status: 400, headers: noStore });
  const query = validateAnalyticsQuery({
    from: parameters.get('from'),
    to: parameters.get('to'),
    model: parameters.get('model') ?? undefined,
    page: 1,
    size: 20,
  });
  if (!query.ok) return Response.json(query, { status: 400, headers: noStore });
  const result = await runNextAuthenticatedRequest((access) =>
    access.user.id !== owner || access.user.issuer !== issuer
      ? Promise.resolve({ ok: false as const, error: { kind: 'session-changed' as const } })
      : exportRequests(access, query.data),
  );
  if (!result.ok)
    return Response.json(result, {
      status: errorStatus(result.error),
      headers: {
        ...noStore,
        ...(result.error.retryAfterSeconds === undefined
          ? {}
          : { 'Retry-After': String(result.error.retryAfterSeconds) }),
      },
    });
  return new Response(new Uint8Array(result.data.bytes), {
    headers: { ...result.data.headers, ...noStore, 'X-Content-Type-Options': 'nosniff' },
  });
}
