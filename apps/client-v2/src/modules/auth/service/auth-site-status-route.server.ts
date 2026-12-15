import 'server-only';
import type { AuthResult, AuthSiteStatus } from '../auth-contract';
import { authErrorHttpStatus, projectAuthHttpError } from '../auth-http-contract';
import { createAuthService } from './create-auth-service.server';
import { readAuthConfig } from './read-auth-config.server';

export async function readAuthSiteStatusResponse(request: Request): Promise<Response> {
  if (new URL(request.url).search) return respond({ ok: false, error: { kind: 'validation' } });
  if (request.signal.aborted) return respond({ ok: false, error: { kind: 'aborted' } });
  const configuration = readAuthConfig();
  if (!configuration.ok) return respond({ ok: false, error: configuration.error });
  const origin = request.headers.get('origin');
  if (origin !== null && origin !== configuration.data.appOrigin)
    return respond({ ok: false, error: { kind: 'forbidden' } });
  try {
    const result = await createAuthService(configuration, {
      requestHeaders: request.headers,
    }).getStatus(request.signal);
    if (request.signal.aborted) return respond({ ok: false, error: { kind: 'aborted' } });
    return respond(result);
  } catch {
    return respond({ ok: false, error: { kind: request.signal.aborted ? 'aborted' : 'network' } });
  }
}

function respond(result: AuthResult<AuthSiteStatus>) {
  const body = result.ok ? result : { ok: false, error: projectAuthHttpError(result.error) };
  return Response.json(body, {
    status: result.ok ? 200 : authErrorHttpStatus(result.error),
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}
