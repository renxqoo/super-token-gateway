import { beforeEach, expect, test, vi } from 'vitest';
import type { AuthResult } from '../../../../../../modules/auth';
import type { AuthenticatedAccess } from '../../../../../../modules/auth/server';
import { GET } from '../route';
import type * as AnalyticsServer from '../../../../../../modules/console/analytics/server';

const ports = vi.hoisted(() => ({ execute: vi.fn(), export: vi.fn() }));
vi.mock('../../../../../../modules/auth/server', () => ({
  runNextAuthenticatedRequest: ports.execute,
}));
vi.mock('../../../../../../modules/console/analytics/server', async (importOriginal) => ({
  ...(await importOriginal<typeof AnalyticsServer>()),
  exportRequests: ports.export,
}));
const issuer = 'https://gateway.example/gateway-test';
const access: AuthenticatedAccess = {
  user: { id: '42', username: 'alice', displayName: 'Alice', issuer },
  accessToken: 'private-test-access',
  upstreamUrl: issuer,
  timeoutMs: 100,
};
function request(overrides: Record<string, string> = {}) {
  const query = new URLSearchParams({
    from: '2026-10-01T00:00:00Z',
    to: '2026-10-08T00:00:00Z',
    owner: '42',
    issuer,
    ...overrides,
  });
  return new Request(`https://oneaster.test/api/console/requests/export?${query}`);
}
beforeEach(() => {
  vi.clearAllMocks();
  ports.execute.mockImplementation(
    (operation: (value: AuthenticatedAccess) => Promise<AuthResult<unknown>>) => operation(access),
  );
  ports.export.mockResolvedValue({
    ok: true,
    data: {
      bytes: new TextEncoder().encode('\ufeffid\nverified\n'),
      headers: { 'content-type': 'text/csv; charset=utf-8' },
    },
  });
});

test.each<Record<string, string>>([
  { owner: '43' },
  { issuer: 'https://other-gateway.example/gateway-test' },
  { issuer: 'https://gateway.example' },
])('a stale browser export cannot read the current issuer/account: %j', async (overrides) => {
  const response = await GET(request(overrides));
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ ok: false, error: { kind: 'session-changed' } });
  expect(ports.export).not.toHaveBeenCalled();
});

test.each<Record<string, string>>([
  { issuer: '' },
  { issuer: 'invalid' },
  { issuer: '058c6c76-ff3b-4345-af0b-adb0aaef9931' },
  { issuer: 'https://gateway.example/gateway-test/' },
  { issuer: 'https://name:password@gateway.example/gateway-test' },
  { issuer: 'https://gateway.example/gateway-test?scope=foreign' },
  { issuer: 'https://gateway.example/gateway-test#foreign' },
  { user_id: '43' },
  { state: 'unknown' },
  { billing_state: 'settled' },
])(
  'invalid or foreign export filters are rejected before session access: %j',
  async (overrides) => {
    expect((await GET(request(overrides))).status).toBe(400);
    expect(ports.execute).not.toHaveBeenCalled();
    expect(ports.export).not.toHaveBeenCalled();
  },
);

test('a verified gateway URL issuer is not rejected as an old UUID and receives private CSV', async () => {
  const response = await GET(request());
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  expect(await response.text()).toContain('verified');
  expect(JSON.stringify(Array.from(response.headers))).not.toContain('private-test-access');
  expect(ports.export).toHaveBeenCalledOnce();
});

test.each([
  { error: { kind: 'business', httpStatus: 413 }, status: 413, retry: null },
  { error: { kind: 'rate-limited', retryAfterSeconds: 60 }, status: 429, retry: '60' },
])('the BFF preserves file error status $status', async ({ error, status, retry }) => {
  ports.export.mockResolvedValue({ ok: false, error });
  const response = await GET(request());
  expect(response.status).toBe(status);
  expect(response.headers.get('retry-after')).toBe(retry);
  expect(response.headers.get('cache-control')).toBe('no-store');
});
