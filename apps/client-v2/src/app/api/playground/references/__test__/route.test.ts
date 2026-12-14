import { beforeEach, expect, test, vi } from 'vitest';
import { runNextAuthenticatedRequest } from '../../../../../modules/auth/server';
import { uploadPlaygroundReference } from '../../../../../modules/playground/server';
import { POST } from '../route';

vi.mock('../../../../../modules/auth/server', () => ({ runNextAuthenticatedRequest: vi.fn() }));
vi.mock('../../../../../modules/playground/server', () => ({
  uploadPlaygroundReference: vi.fn(),
  errorStatus: () => 422,
  errorCode: () => 'invalid',
  errorField: () => {},
}));
const access = {
  accessToken: 'private-token',
  user: { id: '42', issuer: 'https://core.example', username: 'fixture', displayName: 'Fixture' },
  upstreamUrl: 'https://core.example',
  timeoutMs: 1000,
};
function request(owner = '42', issuer = 'https://core.example') {
  return new Request('https://oneaster.example/api/playground/references', {
    method: 'POST',
    headers: { 'X-OneAster-Owner-ID': owner, 'X-OneAster-Issuer': issuer },
  });
}
beforeEach(() => {
  vi.mocked(runNextAuthenticatedRequest).mockReset();
  vi.mocked(uploadPlaygroundReference).mockReset();
});

test('reference upload rejects malformed identity before authentication', async () => {
  expect((await POST(request('0'))).status).toBe(400);
  expect(runNextAuthenticatedRequest).not.toHaveBeenCalled();
  expect(uploadPlaygroundReference).not.toHaveBeenCalled();
});
test.each([
  ['43', 'https://core.example'],
  ['42', 'https://other.example'],
])('reference upload rejects a changed owner or issuer', async (owner, issuer) => {
  vi.mocked(runNextAuthenticatedRequest).mockImplementation((operation) => operation(access));
  expect((await POST(request(owner, issuer))).status).toBe(409);
  expect(uploadPlaygroundReference).not.toHaveBeenCalled();
});
test('reference upload uses the mutation guard and keeps upload errors private', async () => {
  vi.mocked(runNextAuthenticatedRequest).mockImplementation((operation) => operation(access));
  vi.mocked(uploadPlaygroundReference).mockRejectedValue(new Error('private upstream credentials'));
  const response = await POST(request());
  expect(response.status).toBe(422);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(response.headers.get('X-OneAster-Playground-Error')).toBe('invalid');
  expect(await response.text()).not.toContain('private');
  expect(runNextAuthenticatedRequest).toHaveBeenCalledWith(expect.any(Function), true);
});
test('reference upload maps a shared authentication denial without executing', async () => {
  vi.mocked(runNextAuthenticatedRequest).mockResolvedValue({
    ok: false,
    error: { kind: 'unauthenticated' },
  });
  expect((await POST(request())).status).toBe(401);
  expect(uploadPlaygroundReference).not.toHaveBeenCalled();
});
