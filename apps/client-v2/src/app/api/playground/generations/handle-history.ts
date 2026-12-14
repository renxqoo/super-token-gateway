import { isGatewayIssuer } from '../../../../lib/gateway-issuer';
import { isAccountId } from '../../../../lib/validation';
import { runNextAuthenticatedRequest } from '../../../../modules/auth/server';
import { getPublishedModel } from '../../../../modules/models/server';
import {
  errorCode,
  errorContentRange,
  errorRetryAfterSeconds,
  errorStatus,
  readPlaygroundHistory,
  type HistoryRoute,
} from '../../../../modules/playground/server';

export async function handleHistory(request: Request, route: HistoryRoute = {}) {
  const failure = (status: number, code?: string, metadata: FailureMetadata = {}) =>
    historyFailure(request, { status, code, ...metadata });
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
        data: await readPlaygroundHistory(request, access, {
          headers: privateHeaders(),
          readModel: getPublishedModel,
          route,
        }),
      };
    } catch (error) {
      return {
        ok: true,
        data: failure(errorStatus(error), errorCode(error), {
          retryAfterSeconds: errorRetryAfterSeconds(error),
          contentRange: errorContentRange(error),
        }),
      };
    }
  }, false);
  if (result.ok) return result.data;
  if (result.error.kind === 'unauthenticated') return failure(401);
  if (result.error.kind === 'forbidden') return failure(403);
  return failure(503);
}

function privateHeaders() {
  return new Headers({
    'Cache-Control': 'private, no-store',
    Vary: 'Cookie',
    'X-Content-Type-Options': 'nosniff',
  });
}

interface FailureMetadata {
  retryAfterSeconds?: number;
  contentRange?: string;
}

function historyFailure(
  request: Request,
  {
    status,
    code,
    retryAfterSeconds,
    contentRange,
  }: FailureMetadata & { status: number; code?: string },
) {
  const safeCode =
    code ?? (status === 400 ? 'invalid_generation_query' : 'playground_history_unavailable');
  const headers = privateHeaders();
  headers.set('Content-Type', 'application/json');
  headers.set('X-OneAster-Playground-Error', safeCode);
  if (status === 429 && retryAfterSeconds !== undefined)
    headers.set('Retry-After', String(retryAfterSeconds));
  if (status === 416 && contentRange) headers.set('Content-Range', contentRange);
  const body =
    request.method === 'HEAD'
      ? null
      : JSON.stringify({ error: { code: safeCode, message: 'History request failed' } });
  return new Response(body, { headers, status });
}
