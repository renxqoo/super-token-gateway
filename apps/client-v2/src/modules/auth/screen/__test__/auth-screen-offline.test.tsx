import { act, fireEvent, render, screen } from '@testing-library/react';
import { onlineManager } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useAuth } from '../../session';
import { AuthScreen } from '../auth-screen';
import { TestLocaleProvider } from './auth-screen-query-provider';
import { createScreenAuthView, siteStatus } from './auth-screen-test-fixture';

const navigation = vi.hoisted(() => ({ replace: vi.fn(), search: new URLSearchParams() }));
vi.mock('../../../../lib/navigation', async () => ({
  useRouter: () => navigation,
  Link: (await import('next/link')).default,
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => navigation.search }));
vi.mock('../../session', () => ({ useAuth: vi.fn() }));

beforeEach(() => {
  navigation.replace.mockReset();
  navigation.search = new URLSearchParams();
  vi.useFakeTimers();
  onlineManager.setOnline(false);
});
afterEach(() => {
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
});

for (const mode of ['login', 'register'] as const) {
  test.each(['rejected', 'stalled'] as const)(
    `offline ${mode} with a %s read ends within its budget and cannot submit retained credentials on reconnect`,
    async (failure) => {
      const auth = createScreenAuthView();
      vi.mocked(useAuth).mockReturnValue(auth);
      const actions = { registerAuthAction: vi.fn().mockResolvedValue({ ok: true, data: null }) };
      const fetcher = vi.fn<typeof fetch>((_path, init) => {
        if (onlineManager.isOnline())
          return Promise.resolve(Response.json({ ok: true, data: siteStatus }));
        if (failure === 'rejected') return Promise.reject(new TypeError('Failed to fetch'));
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
            once: true,
          });
        });
      });
      vi.stubGlobal('fetch', fetcher);
      const view = render(
        <TestLocaleProvider>
          <AuthScreen
            actions={actions}
            mode={mode}
            siteStatusUpdatedAt={10}
            siteStatus={{ ok: false, error: { kind: 'network' } }}
          />
        </TestLocaleProvider>,
      );
      fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice' } });
      fireEvent.change(screen.getByLabelText('Password'), {
        target: { value: 'ValidPassword-123' },
      });
      fireEvent.submit(screen.getByRole('form'));
      expect.soft(fetcher).toHaveBeenCalledOnce();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15000);
      });
      const busyAfterBudget = screen.getByRole('form').getAttribute('aria-busy');
      expect.soft(busyAfterBudget).toBe('false');
      expect.soft(fetcher).toHaveBeenCalledTimes(failure === 'rejected' ? 2 : 1);
      expect(auth.login).not.toHaveBeenCalled();
      expect(actions.registerAuthAction).not.toHaveBeenCalled();
      const readsBeforeReconnect = fetcher.mock.calls.length;
      await act(async () => {
        onlineManager.setOnline(true);
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect.soft(fetcher).toHaveBeenCalledTimes(readsBeforeReconnect);
      expect.soft(auth.login).not.toHaveBeenCalled();
      expect.soft(actions.registerAuthAction).not.toHaveBeenCalled();
      expect.soft(navigation.replace).not.toHaveBeenCalled();
      expect(busyAfterBudget).toBe('false');
      expect(screen.getByLabelText('Username')).toHaveValue('alice');
      expect(screen.getByLabelText('Password')).toHaveValue('ValidPassword-123');
      await act(async () => {
        fireEvent.submit(screen.getByRole('form'));
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(fetcher).toHaveBeenCalledTimes(readsBeforeReconnect + 1);
      const credentials = { username: 'alice', password: 'ValidPassword-123' };
      if (mode === 'login') {
        expect(auth.login).toHaveBeenCalledExactlyOnceWith(credentials, expect.any(AbortSignal));
        expect(actions.registerAuthAction).not.toHaveBeenCalled();
        expect(navigation.replace).toHaveBeenCalledExactlyOnceWith('/console');
      } else {
        expect(actions.registerAuthAction).toHaveBeenCalledExactlyOnceWith(credentials);
        expect(auth.login).not.toHaveBeenCalled();
        expect(navigation.replace).toHaveBeenCalledExactlyOnceWith('/login?next=%2Fconsole');
      }
      view.unmount();
    },
  );
}
