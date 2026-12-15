import { describe, expect, it } from 'vitest';
import { gatewayURL, readGatewayBaseURL } from '../gateway-url';

describe('gateway deployment URL boundaries', () => {
  it('retains the isolated prefix for native and facade requests', () => {
    expect(gatewayURL('https://api.oneaster.ai/gateway-test', '/api/user/login').href).toBe(
      'https://api.oneaster.ai/gateway-test/api/user/login',
    );
    expect(
      gatewayURL('https://api.oneaster.ai/gateway-test/', '/oneaster/v1/model-catalog').href,
    ).toBe('https://api.oneaster.ai/gateway-test/oneaster/v1/model-catalog');
    expect(gatewayURL('https://api.oneaster.ai', '/pg/chat/completions').href).toBe(
      'https://api.oneaster.ai/pg/chat/completions',
    );
  });

  it.each([
    'https://user:secret@api.oneaster.ai',
    'https://api.oneaster.ai/gateway-test?secret=x',
    'https://api.oneaster.ai/#x',
    'http://example.com',
    'https://api.oneaster.ai/%2e%2e',
    'https://api.oneaster.ai/a/../b',
  ])('rejects unsafe base %s', (base) => {
    expect(readGatewayBaseURL(base)).toBeNull();
  });

  it('accepts a loopback test service and normalizes a trailing slash', () => {
    expect(readGatewayBaseURL('http://127.0.0.1:3400/gateway-test/')).toBe(
      'http://127.0.0.1:3400/gateway-test',
    );
  });

  it.each(['//attacker.test/api/user', '/api/../secret', '/api/%2e%2e/secret', '/api/\\secret'])(
    'does not escape a configured deployment through %s',
    (path) => {
      expect(() => gatewayURL('https://api.oneaster.ai/gateway-test', path)).toThrow();
    },
  );
});
