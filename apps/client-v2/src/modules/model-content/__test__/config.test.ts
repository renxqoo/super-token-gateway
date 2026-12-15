import { afterEach, expect, test, vi } from 'vitest';
import { readModelPreviewConfig } from '../config.server';
afterEach(() => vi.unstubAllEnvs());

test('preview uses the single content origin and an explicit trusted application destination', () => {
  vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'https://cms.example');
  vi.stubEnv('ONEASTER_APP_ORIGIN', 'https://app.example');
  expect(readModelPreviewConfig()).toEqual({
    cmsOrigin: 'https://cms.example',
    appOrigin: 'https://app.example',
  });
});

test.each(['ONEASTER_CONTENT_ORIGIN', 'ONEASTER_APP_ORIGIN'])(
  'missing %s cannot invent a local destination',
  (key) => {
    vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'https://cms.example');
    vi.stubEnv('ONEASTER_APP_ORIGIN', 'https://app.example');
    Reflect.deleteProperty(process.env, key);
    expect(() => readModelPreviewConfig()).toThrow();
  },
);

test('production requires HTTPS while local development permits explicit loopback HTTP', () => {
  vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'http://127.0.0.1:4193');
  vi.stubEnv('ONEASTER_APP_ORIGIN', 'http://127.0.0.1:9090');
  vi.stubEnv('NODE_ENV', 'test');
  expect(readModelPreviewConfig().appOrigin).toBe('http://127.0.0.1:9090');
  vi.stubEnv('NODE_ENV', 'production');
  expect(() => readModelPreviewConfig()).toThrow();
});

test.each([
  'http://remote.example',
  'https://name:secret@app.example',
  'https://app.example/path',
  'https://app.example?private=1',
  'https://app.example/#preview',
])('unsafe application origin %s is rejected', (origin) => {
  vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'https://cms.example');
  vi.stubEnv('ONEASTER_APP_ORIGIN', origin);
  expect(() => readModelPreviewConfig()).toThrow();
});
