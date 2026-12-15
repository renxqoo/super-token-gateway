import 'server-only';
import { readGatewayBaseURL } from '../../../lib/gateway-url';

export function readPublicApiOrigin() {
  const base = readGatewayBaseURL(
    process.env.GATEWAY_PUBLIC_URL ?? process.env.ONEASTER_PUBLIC_API_ORIGIN,
  );
  if (!base || (process.env.NODE_ENV === 'production' && new URL(base).protocol !== 'https:'))
    return null;
  if (new URL(base).pathname.endsWith('/v1')) return null;
  return base;
}
