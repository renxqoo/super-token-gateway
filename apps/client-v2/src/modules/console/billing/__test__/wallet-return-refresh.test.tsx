import { WalletQueryTestProvider, walletSnapshot } from '../testing/wallet-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { WalletPage } from '../wallet-page';
import type { WalletTestRead } from '../testing/wallet-query';
import { wallet } from './payment-fixtures';

vi.mock('../../account', () => ({ useConsoleErrorRecovery: vi.fn() }));
beforeEach(() => vi.spyOn(document, 'hidden', 'get').mockReturnValue(false));

test('wallet return refresh keeps authorized prior data on a network error, then hides it on identity failure', async () => {
  const load = vi
    .fn<WalletTestRead>()
    .mockResolvedValueOnce({ ok: false, error: { kind: 'network' } })
    .mockResolvedValueOnce({ ok: false, error: { kind: 'network' } })
    .mockResolvedValue({ ok: false, error: { kind: 'unauthenticated' } });
  render(
    <ConsoleTestProvider>
      <WalletQueryTestProvider read={load}>
        <WalletPage initial={walletSnapshot({ ok: true, data: wallet })} refreshOnFocus />
      </WalletQueryTestProvider>
    </ConsoleTestProvider>,
  );
  fireEvent(window, new Event('focus'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Unable to connect');
  expect(screen.getByText('Balance')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(screen.queryByText('Balance')).not.toBeInTheDocument());
  fireEvent(window, new Event('focus'));
  fireEvent(document, new Event('visibilitychange'));
  expect(load).toHaveBeenCalledTimes(3);
});

test('an initially unauthenticated wallet never performs an automatic focus refresh', () => {
  const load = vi.fn<WalletTestRead>();
  render(
    <ConsoleTestProvider>
      <WalletQueryTestProvider read={load}>
        <WalletPage
          initial={walletSnapshot({ ok: false, error: { kind: 'unauthenticated' } })}

          refreshOnFocus
        />
      </WalletQueryTestProvider>
    </ConsoleTestProvider>,
  );
  fireEvent(window, new Event('focus'));
  fireEvent(document, new Event('visibilitychange'));
  expect(load).not.toHaveBeenCalled();
  expect(screen.queryByText('Balance')).not.toBeInTheDocument();
});

test('hidden wallet does not refresh until the page becomes visible and late unmounted data is ignored', async () => {
  const next = Promise.withResolvers<Awaited<ReturnType<WalletTestRead>>>();
  const load = vi.fn<WalletTestRead>().mockReturnValue(next.promise);
  const view = render(
    <ConsoleTestProvider>
      <WalletQueryTestProvider read={load}>
        <WalletPage initial={walletSnapshot({ ok: true, data: wallet })} refreshOnFocus />
      </WalletQueryTestProvider>
    </ConsoleTestProvider>,
  );
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  fireEvent(window, new Event('focus'));
  expect(load).not.toHaveBeenCalled();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  fireEvent(document, new Event('visibilitychange'));
  await waitFor(() => expect(load).toHaveBeenCalledOnce());
  view.unmount();
  next.resolve({ ok: true, data: { ...wallet, balanceMicro: '9999999' } });
  await next.promise;
  fireEvent(window, new Event('focus'));
  expect(load).toHaveBeenCalledOnce();
});
