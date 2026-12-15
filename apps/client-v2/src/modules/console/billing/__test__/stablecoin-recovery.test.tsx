import { checkoutFor } from './checkout-controls';
import { display, owner, quantity } from './billing-page-harness';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { paymentIntentScope } from '../payment-intent-storage';
import { mockCheckoutTab } from './payment-tab-fixture';
vi.mock('../../account', () => ({
  useConsoleAccount: () => owner,
  useConsoleErrorRecovery: vi.fn(),
}));
beforeEach(() => {
  sessionStorage.clear();
  mockCheckoutTab();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  owner.id = '42';
  owner.issuer = 'core-a';
});
async function chooseStable(amount: string) {
  quantity(amount);
  await waitFor(() => expect(checkoutFor('crypto')).toBeEnabled());

  fireEvent.click(checkoutFor('crypto'));
  const network = await screen.findByRole('button', { name: 'USDT · TRON (TRC20)' });

  fireEvent.click(network);
}
test('Amount shown on ordinary payment must match amount submitted after timeout', async () => {
  const f = display();
  f.now.create.mockResolvedValue({ ok: false, error: { kind: 'timeout' } });
  await chooseStable('50');
  await waitFor(() => expect(f.now.create).toHaveBeenCalledOnce());

  const resume = await screen.findByRole('button', { name: 'Resume payment' });
  const [[original]] = f.now.create.mock.calls;
  expect(original).toMatchObject({ amountUsdCents: '5000', payCurrency: 'usdttrc20' });
  quantity('10');
  expect(checkoutFor('crypto')).toBeDisabled();
  expect(screen.getByText(/\$50\.00.*TRON/)).toBeVisible();
  fireEvent.click(checkoutFor('crypto'));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(f.now.create).toHaveBeenCalledOnce();
  mockCheckoutTab();
  fireEvent.click(resume);
  await waitFor(() => expect(f.now.create).toHaveBeenCalledTimes(2));
  expect(f.now.create.mock.calls[1][0]).toEqual(original);
});
test('storage failure has visible feedback in BillingPage', async () => {
  const f = display();
  f.now.create.mockResolvedValue({ ok: false, error: { kind: 'timeout' } });
  const original = window.sessionStorage;
  const storage = vi.fn((name: string, value: string) => {
    if (name === paymentIntentScope(owner)) throw new Error('blocked');
    original.setItem(name, value);
  });
  vi.stubGlobal('sessionStorage', {
    setItem: storage,
    getItem: original.getItem.bind(original),
    removeItem: original.removeItem.bind(original),
    clear: original.clear.bind(original),
  });
  try {
    await chooseStable('10');
    await waitFor(() =>
      expect(storage).toHaveBeenCalledWith(paymentIntentScope(owner), expect.any(String)),
    );
    await waitFor(() => expect(checkoutFor('crypto')).toBeEnabled());
    expect(f.now.create).not.toHaveBeenCalled();

    expect(await screen.findByText(/cannot save your payment request/i)).toBeVisible();
  } finally {
    vi.unstubAllGlobals();
  }
});
