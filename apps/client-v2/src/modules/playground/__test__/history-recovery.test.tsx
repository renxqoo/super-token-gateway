import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AuthAccountQueryProvider, AuthProvider, useAuth, type AuthSession } from '../../auth';
import { useAccountQueryScope } from '../../../lib/query';
import { usePlaygroundHistory } from '../history-query';
import { scope, summary } from './history-fixture';

vi.mock('../../auth/store/request-auth-lock', () => ({
  requestAuthLock: (task: () => Promise<unknown>) => task(),
}));
beforeEach(() =>
  vi.stubGlobal(
    'BroadcastChannel',
    vi.fn(function channel() {
      return { close: vi.fn(), addEventListener: vi.fn(), postMessage: vi.fn() };
    }),
  ),
);
afterEach(() => vi.unstubAllGlobals());
const session: AuthSession = {
  user: { ...scope.identity, username: 'aster', displayName: 'Aster' },
  accessExpiresAt: Date.now() + 3600000,
  sessionExpiresAt: Date.now() + 86400000,
};

test.each([401, 409])(
  'public private-history %s rejects identity; failed recovery stays hidden and same-owner manual proof restores reads',
  async (status) => {
    const restore = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: { kind: 'network' } })
      .mockResolvedValue({ ok: true, data: session });
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(null, {
          status,
          headers: { 'X-OneAster-Playground-Error': 'playground_history_unavailable' },
        }),
      )
      .mockImplementation(() =>
        Promise.resolve(Response.json({ items: [summary({ artifacts: [] })], next_cursor: null })),
      );
    vi.stubGlobal('fetch', fetcher);
    const view = renderHook(
      () => ({
        history: usePlaygroundHistory(scope),
        account: useAccountQueryScope(),
        auth: useAuth(),
      }),
      {
        wrapper: ({ children }) => (
          <AuthProvider
            initialSnapshot={{ status: 'authenticated', session }}
            actions={{
              restore,
              login: () => Promise.resolve({ ok: true, data: session }),
              logout: () => Promise.resolve({ ok: true, data: null }),
            }}
          >
            <AuthAccountQueryProvider>{children}</AuthAccountQueryProvider>
          </AuthProvider>
        ),
      },
    );
    await waitFor(() => expect(view.result.current.auth.status).toBe('unavailable'));
    expect(view.result.current.account.enabled).toBe(false);
    expect(view.result.current.history.snapshot.items).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await act(async () => {
      await view.result.current.auth.restore(false);
    });
    await waitFor(() => expect(view.result.current.history.snapshot.items).toHaveLength(1));
    expect(view.result.current.account.enabled).toBe(true);
    expect(view.result.current.account.epoch).toBe(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(restore).toHaveBeenCalledTimes(2);
  },
);
