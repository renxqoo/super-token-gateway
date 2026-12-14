import { expect, it } from 'vitest';
import { isGatewayIssuer } from '../gateway-issuer';
it.each([
  'https://gateway.test/gateway-test',
  'https://gateway.test',
  'http://127.0.0.1:9000/gateway-test',
  '11111111-1111-4111-8111-111111111111',
])('accepts safe native or saved local issuer %s', (issuer) => {
  expect(isGatewayIssuer(issuer)).toBe(true);
});
it.each([
  null,
  'https://gateway.test/gateway-test/',
  'https://user:pass@gateway.test',
  'https://gateway.test?token=x',
  'https://gateway.test/../api',
  'http://evil.test',
  'bad',
  'https://gateway.test#token',
])('rejects unsafe issuer %s', (issuer) => {
  expect(isGatewayIssuer(issuer)).toBe(false);
});
