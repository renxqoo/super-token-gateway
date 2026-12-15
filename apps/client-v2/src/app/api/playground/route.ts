import { isGatewayIssuer } from '../../../lib/gateway-issuer';
import { isAccountId } from '../../../lib/validation';
import { runNextAuthenticatedRequest } from '../../../modules/auth/server';
import {
  errorCode,
  errorField,
  errorStatus,
  executePlayground,
  observeVideo,
  recoverPlayground,
} from '../../../modules/playground/server';
import { readPlaygroundPublication } from '../../playground-publication.server';

export async function POST(request: Request) {
  return playgroundRequest(request, true);
}

export async function GET(request: Request) {
  return playgroundRequest(request, false);
}

async function playgroundRequest(request: Request, mutation: boolean) {
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    Vary: 'Cookie',
    'X-Content-Type-Options': 'nosniff',
    'X-Accel-Buffering': 'no',
  });
  const owner = request.headers.get('X-OneAster-Owner-ID');
  const issuer = request.headers.get('X-OneAster-Issuer');
  if (!owner || !isAccountId(owner) || !isGatewayIssuer(issuer))
    return Response.json({ ok: false }, { headers, status: 400 });
  const result = await runNextAuthenticatedRequest(async (access) => {
    if (access.user.id !== owner || access.user.issuer !== issuer)
      return { ok: true, data: Response.json({ ok: false }, { headers, status: 409 }) };
    try {
      let data: Response;
      if (mutation)
        data = await executePlayground(request, access, {
          headers,
          readPublication: readPlaygroundPublication,
        });
      else if (new URL(request.url).searchParams.has('video'))
        data = await observeVideo(request, access, headers);
      else data = await recoverPlayground(request, access, headers);
      return { ok: true, data };
    } catch (error) {
      const code = errorCode(error);
      if (code) headers.set('X-OneAster-Playground-Error', code);
      const field = errorField(error);
      if (field) headers.set('X-OneAster-Playground-Field', field);
      return {
        ok: true,
        data: Response.json({ ok: false, code, field }, { headers, status: errorStatus(error) }),
      };
    }
  }, mutation);
  if (result.ok) return result.data;
  let status = 503;
  if (result.error.kind === 'unauthenticated') status = 401;
  if (result.error.kind === 'forbidden') status = 403;
  return Response.json({ ok: false }, { headers, status });
}
