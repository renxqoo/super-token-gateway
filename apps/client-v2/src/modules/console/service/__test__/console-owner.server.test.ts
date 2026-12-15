import { beforeEach, expect, test, vi } from 'vitest';
import type { AuthResult } from '../../../auth';
import type { AuthenticatedAccess } from '../../../auth/server';
import { runConsoleQuery } from '../server';

const execute = vi.hoisted(() => vi.fn());
vi.mock('../../../auth/server', () => ({ runNextAuthenticatedRequest: execute }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers({ origin: 'https://console.example' })),
}));
const issuer = '058c6c76-ff3b-4345-af0b-adb0aaef9931';
const otherIssuer = '018d6c76-ff3b-4345-af0b-adb0aaef9931';
const access: AuthenticatedAccess = {
  user: { id: '42', username: 'alice', displayName: 'Alice', issuer },
  accessToken: 'private-test-access',
  upstreamUrl: 'https://api.example',
  timeoutMs: 100,
};
beforeEach(() => {
  execute.mockImplementation(
    (operation: (value: AuthenticatedAccess) => Promise<AuthResult<unknown>>) => operation(access),
  );
});

test.each([{ id: '42', issuer: otherIssuer }, { id: '43', issuer }, { id: '42' }])(
  'an old console owner cannot run operations against a changed account: %j',
  async (owner) => {
    const operation = vi.fn().mockResolvedValue({ ok: true, data: 'private records' });
    expect(await runConsoleQuery(operation, true, owner)).toEqual({
      ok: false,
      error: { kind: 'session-changed' },
    });
    expect(operation).not.toHaveBeenCalled();
  },
);

test('the exact authenticated issuer and user can run the bound mutation', async () => {
  const operation = vi.fn().mockResolvedValue({ ok: true, data: 'confirmed' });
  expect(await runConsoleQuery(operation, true, { id: '42', issuer })).toEqual({
    ok: true,
    data: 'confirmed',
  });
  expect(operation).toHaveBeenCalledOnce();
  expect(execute.mock.calls[0][1]).toBe(true);
});

test.each([null, '42', 42, { id: '42', issuer: null }])(
  'malformed action owners fail closed instead of throwing: %j',
  async (owner) => {
    const operation = vi.fn();
    expect(await runConsoleQuery(operation, false, owner)).toEqual({
      ok: false,
      error: { kind: 'session-changed' },
    });
    expect(operation).not.toHaveBeenCalled();
  },
);
