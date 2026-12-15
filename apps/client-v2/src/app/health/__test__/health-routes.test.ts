import { beforeEach, expect, test, vi } from 'vitest';
import { GET as live } from '../live/route';
import { GET as ready } from '../ready/route';
import { ContentReadError, readContentJson } from '../../../lib/content/server';
import type * as contentServer from '../../../lib/content/server';

vi.mock('../../../lib/content/server', async (importOriginal) => ({
  ...(await importOriginal<typeof contentServer>()),
  readContentJson: vi.fn(),
}));

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('ONEASTER_BUILT_CONTENT_ORIGIN', 'https://cms.example');
});

test('liveness reports live without upstream access', async () => {
  const response = live();
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  await expect(response.json()).resolves.toEqual({ live: true });
});

test('readiness reports ready when the content source responds', async () => {
  vi.mocked(readContentJson).mockResolvedValue({ contractVersion: 5 });
  const response = await ready(new Request('https://oneaster.ai/health/ready'));
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  await expect(response.json()).resolves.toEqual({ ready: true });
  expect(vi.mocked(readContentJson).mock.calls[0]?.[0]).toBe('/v1/public/interface');
  expect(vi.mocked(readContentJson).mock.calls[0]?.[1]).toEqual({});
});

test.each(['unavailable', 'configuration'] as const)(
  'readiness reports not ready when the content source fails or is not configured: %s',
  async (reason) => {
    vi.mocked(readContentJson).mockRejectedValue(new ContentReadError(reason));
    const response = await ready(new Request('https://oneaster.ai/health/ready'));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ ready: false });
  },
);

test('readiness rethrows when the caller aborts the request', async () => {
  const controller = new AbortController();
  controller.abort();
  vi.mocked(readContentJson).mockRejectedValue(new ContentReadError('unavailable'));
  await expect(
    ready(new Request('https://oneaster.ai/health/ready', { signal: controller.signal })),
  ).rejects.toMatchObject({ reason: 'unavailable' });
});
