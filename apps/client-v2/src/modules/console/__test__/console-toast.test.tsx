import { WalletQueryTestProvider, walletSnapshot } from '../billing/testing/wallet-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { Toaster } from '../../../components/ui/toast';
import { TestLocaleProvider } from '../../../i18n/testing/locale-provider';
import { WalletPage } from '../billing';
import { ConsoleResourceError } from '../index';

test('wallet failures use a retryable toast without leaving an inline error panel', async () => {
  const load = vi
    .fn()
    .mockResolvedValueOnce({ ok: false, error: { kind: 'invalid-response' } })
    .mockResolvedValueOnce({ ok: true, data: { userId: '42', balanceMicro: '10000' } });
  render(
    <TestLocaleProvider>
      <Toaster>
        <main>
          <WalletQueryTestProvider read={load} owner={{ id: '42', issuer: 'https://core.example' }}>
            <WalletPage
              initial={walletSnapshot(
                { ok: false, error: { kind: 'invalid-response' } },
                { id: '42', issuer: 'https://core.example' },
              )}
            />
          </WalletQueryTestProvider>
        </main>
      </Toaster>
    </TestLocaleProvider>,
  );
  const notification = await screen.findByText(
    'The service returned an unexpected response. Please try again.',
  );
  expect(notification.closest('[data-slot="toast"]')).not.toBeNull();
  expect(within(screen.getByRole('main')).queryByRole('alert')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(load).toHaveBeenCalledOnce());
  await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible());
  expect(document.querySelectorAll('[data-slot="toast"]')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Balance')).toBeVisible();
  expect(load).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(document.querySelector('[data-slot="toast"]')).toBeNull());
});

test('a persistent recovery toast keeps its retry action after the normal notification timeout', async () => {
  vi.useFakeTimers();
  const retry = vi.fn();
  render(
    <TestLocaleProvider>
      <Toaster>
        <ConsoleResourceError error={{ kind: 'network' }} onRetry={retry} timeout={0} />
      </Toaster>
    </TestLocaleProvider>,
  );
  await act(() => vi.advanceTimersByTimeAsync(6000));
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(retry).toHaveBeenCalledOnce();
});

test('an unmounted error toast cannot start a stale retry while its exit animation finishes', () => {
  const retry = vi.fn();
  const content = (visible: boolean) => (
    <TestLocaleProvider>
      <Toaster>
        {visible && <ConsoleResourceError error={{ kind: 'network' }} onRetry={retry} />}
      </Toaster>
    </TestLocaleProvider>
  );
  const view = render(content(true));
  const button = screen.getByRole('button', { name: 'Try again' });
  view.rerender(content(false));
  fireEvent.click(button);
  expect(retry).not.toHaveBeenCalled();
});
