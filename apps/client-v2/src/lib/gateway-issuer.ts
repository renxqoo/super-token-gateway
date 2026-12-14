import { readGatewayBaseURL } from './gateway-url';

export function isGatewayIssuer(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  return (
    readGatewayBaseURL(value) === value ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  );
}
