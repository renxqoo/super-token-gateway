import 'server-only';
import type { AuthError } from '../../auth';
import { isAccountId, isRecord } from '../../../lib/validation';
import { isGatewayIssuer } from '../../../lib/gateway-issuer';

export const supportResponseHeaders = {
  'Cache-Control': 'private, no-store',
  Vary: 'Cookie',
  'X-Content-Type-Options': 'nosniff',
};
export function supportRouteFailure(error: AuthError) {
  const status = error.httpStatus ?? errorStatus(error);
  return Response.json({ ok: false, error }, { status, headers: supportResponseHeaders });
}
export function supportRouteOwner(request: Request) {
  const id = request.headers.get('X-OneAster-Owner');
  const issuer = request.headers.get('X-OneAster-Issuer') ?? undefined;
  return id && isAccountId(id) && (issuer === undefined || isGatewayIssuer(issuer))
    ? { id, issuer }
    : null;
}
export function isSupportOwner(owner: unknown, user: { id: string; issuer?: string }) {
  return isRecord(owner) && owner.id === user.id && owner.issuer === user.issuer;
}

function errorStatus(error: AuthError) {
  if (error.kind === 'unauthenticated') return 401;
  if (error.kind === 'forbidden' || error.kind === 'session-changed') return 403;
  if (error.kind === 'validation') return 400;
  return 502;
}
