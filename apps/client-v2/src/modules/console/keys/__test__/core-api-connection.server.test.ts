import { afterEach, expect, test, vi } from 'vitest';
import { readPublicApiOrigin } from '../server';

afterEach(() => vi.unstubAllEnvs());

test('the public API origin is read at runtime without exposing the internal Core origin', () => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('ONEASTER_API_ORIGIN', 'http://127.0.0.1:8081');
  vi.stubEnv('ONEASTER_PUBLIC_API_ORIGIN', '');
  expect(readPublicApiOrigin()).toBeNull();
  vi.stubEnv('ONEASTER_PUBLIC_API_ORIGIN', 'https://public-api.example:9443/');
  expect(readPublicApiOrigin()).toBe('https://public-api.example:9443');
  vi.stubEnv('ONEASTER_PUBLIC_API_ORIGIN', 'https://another-api.example');
  expect(readPublicApiOrigin()).toBe('https://another-api.example');
});

test.each([
  '',
  'not a URL',
  'https://user:secret@api.example',
  'https://api.example/gateway-test/../v1',
  'https://api.example/v1',
  'https://api.example?secret=value',
  'https://api.example#fragment',
  'http://api.example',
  'http://localhost:8081',
  'javascript:alert(1)',
])('unsafe production public API configuration is unavailable: %s', (value) => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('ONEASTER_PUBLIC_API_ORIGIN', value);
  expect(readPublicApiOrigin()).toBeNull();
});

test.each(['localhost', '127.0.0.1', '[::1]'])(
  'local development can explicitly use the %s HTTP Core origin',
  (host) => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('ONEASTER_PUBLIC_API_ORIGIN', `http://${host}:8081`);
    expect(readPublicApiOrigin()).toBe(`http://${host}:8081`);
  },
);

test('development still rejects nonlocal unencrypted public API origins', () => {
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('ONEASTER_PUBLIC_API_ORIGIN', 'http://api.example');
  expect(readPublicApiOrigin()).toBeNull();
});
test('public SDK URLs preserve an explicitly configured deployment prefix', () => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('ONEASTER_PUBLIC_API_ORIGIN', 'https://api.example/gateway-test/');
  expect(readPublicApiOrigin()).toBe('https://api.example/gateway-test');
});
