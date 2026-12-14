import { expect, test, vi } from 'vitest';
import { readWallet } from '../server';
import type { ConsoleRequest } from '../../service/server';
import { runConsoleQuery } from '../../service/server';

vi.mock('../../service/server', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  runConsoleQuery: vi.fn(),
}));

test('wallet SSR reads the service directly and stamps the completed owner-bound DTO', async () => {
  const owner = { id: '42', issuer: 'https://core.example' };
  const time = vi.spyOn(Date, 'now').mockReturnValue(1000);
  const request = vi.fn<ConsoleRequest>().mockImplementation(({ path }) => {
    time.mockReturnValue(2000);
    return Promise.resolve({
      ok: true,
      data:
        path === '/api/v1/auth/me'
          ? {
              user: { id: '42', email: 'u@example.com', display_name: 'User' },
              organizations: [
                {
                  org_id: 'org-1',
                  kind: 'PERSONAL',
                  status: 'ACTIVE',
                  role: 'OWNER',
                  default_billing_account_id: 'ba-1',
                  billing_currency: 'POINTS',
                },
              ],
            }
          : {
              available_atoms: '12345600000000000000',
            },
    });
  });
  vi.mocked(runConsoleQuery).mockImplementation((operation) => operation(request));
  const snapshot = await readWallet(owner);
  expect(snapshot).toEqual({
    owner,
    result: { ok: true, data: { userId: '42', balanceMicro: '123456' } },
    dataUpdatedAt: 2000,
  });
  expect(runConsoleQuery).toHaveBeenCalledWith(expect.any(Function), false, owner);
  expect(request.mock.calls.map(([input]) => input.path)).toEqual([
    '/api/v1/auth/me',
    '/api/v1/billing-accounts/ba-1/wallet',
  ]);
});
