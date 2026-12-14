import { beforeEach, expect, test, vi } from 'vitest';
import { runNextAuthenticatedRequest } from '../../../../modules/auth/server';
import { POST } from '../route';

vi.mock('../../../../modules/auth/server', () => ({ runNextAuthenticatedRequest: vi.fn() }));

const session = {
  accessToken: 'private-wallet-session',
  user: { id: '42', issuer: 'https://core.example', username: 'fixture', displayName: 'Fixture' },
  upstreamUrl: 'https://core.example',
  timeoutMs: 1000,
};

function request(owner: string, issuer = 'https://core.example') {
  return new Request('https://oneaster.example/api/playground', {
    method: 'POST',
    headers: { 'X-OneAster-Owner-ID': owner, 'X-OneAster-Issuer': issuer },
  });
}

beforeEach(() => {
  vi.mocked(runNextAuthenticatedRequest).mockReset();
});

test('malformed account identity is rejected before authentication', async () => {
  expect((await POST(request('0'))).status).toBe(400);
  expect(runNextAuthenticatedRequest).not.toHaveBeenCalled();
});

test('an Origin denial from the shared session guard blocks execution', async () => {
  vi.mocked(runNextAuthenticatedRequest).mockResolvedValue({
    ok: false,
    error: { kind: 'forbidden' },
  });
  const response = await POST(request('42'));
  expect(response.status).toBe(403);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(runNextAuthenticatedRequest).toHaveBeenCalledWith(expect.any(Function), true);
});

test.each([
  ['43', 'https://core.example'],
  ['42', 'https://other.example'],
])('rejects cross-account and cross-issuer submissions', async (owner, issuer) => {
  vi.mocked(runNextAuthenticatedRequest).mockImplementation((operation) => operation(session));
  expect((await POST(request(owner, issuer))).status).toBe(409);
});
