import 'server-only';
import { cookies } from 'next/headers';
import type { AuthResult, AuthSession } from '../auth-contract';
import {
  authErrorHttpStatus,
  authServerTimeHeader,
  projectAuthHttpError,
} from '../auth-http-contract';
import { createAuthService } from './create-auth-service.server';
import { createNextAuthCookieJar } from './next-auth-adapters.server';
import { readAuthConfig } from './read-auth-config.server';

export async function restoreAuthSessionResponse(
  request: Request,
  options: { clock?: () => number } = {},
): Promise<Response> {
  const clock = options.clock ?? Date.now;
  if (new URL(request.url).search)
    return respond({ ok: false, error: { kind: 'validation' } }, clock);
  if (request.signal.aborted) return respond({ ok: false, error: { kind: 'aborted' } }, clock);
  const configuration = readAuthConfig();
  if (!configuration.ok) {
    console.error('Invalid OneAster authentication configuration', {
      fields: configuration.invalidFields,
    });
    return respond({ ok: false, error: configuration.error }, clock);
  }
  if (request.headers.get('origin') !== configuration.data.appOrigin)
    return respond({ ok: false, error: { kind: 'forbidden' } }, clock);
  try {
    const jar = createNextAuthCookieJar(await cookies(), request.headers.get('cookie'));
    const result = await createAuthService(configuration, {
      requestHeaders: request.headers,
      clock,
    }).restore(jar);
    return respond(result, clock);
  } catch {
    return respond({ ok: false, error: { kind: 'network' } }, clock);
  }
}

function respond(result: AuthResult<AuthSession | null>, clock: () => number) {
  const body = result.ok ? result : { ok: false, error: projectAuthHttpError(result.error) };
  return Response.json(body, {
    status: result.ok ? 200 : authErrorHttpStatus(result.error),
    headers: {
      'Cache-Control': 'private, no-store',
      Vary: 'Cookie',
      'X-Content-Type-Options': 'nosniff',
      [authServerTimeHeader]: String(clock()),
    },
  });
}
