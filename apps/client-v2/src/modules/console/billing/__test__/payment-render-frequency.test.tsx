import { render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { PaymentOrderPage } from '../payment-order-page';
import { PaymentOrderDetails } from '../payment-order-details';
import { advance, fetcher, fixture, order, owner } from './order-query-fixture';

vi.mock('../payment-order-details', async (original) => {
  const actual = await original<{ PaymentOrderDetails: typeof PaymentOrderDetails }>();
  return { PaymentOrderDetails: vi.fn(actual.PaymentOrderDetails) };
});

function display(milliseconds: number | null) {
  const f = fixture();
  const current = {
    ...order,
    expiresAt: milliseconds === null ? null : new Date(Date.now() + milliseconds).toISOString(),
  };
  const dataUpdatedAt = Date.now();
  return render(
    <ConsoleTestProvider>
      <f.Provider>
        <PaymentOrderPage
          id={current.id}
          initial={{ owner, result: { ok: true, data: current }, dataUpdatedAt }}
          initialWallet={{
            owner,
            result: { ok: true, data: { userId: owner.id, balanceMicro: '0' } },
            dataUpdatedAt,
          }}
          capabilities={{
            owner,
            result: { ok: false, error: { kind: 'forbidden' } },
            dataUpdatedAt,
          }}
        />
      </f.Provider>
    </ConsoleTestProvider>,
  );
}

test('regression: countdown seconds cannot rerender the order details and the rest of the page', async () => {
  display(10000);
  await advance(1);
  const renders = vi.mocked(PaymentOrderDetails).mock.calls.length;
  for (let second = 0; second < 3; second++) await advance(1000);
  expect(screen.getByText(/0:07/)).toBeVisible();
  expect(vi.mocked(PaymentOrderDetails).mock.calls.length - renders).toBe(0);
  expect(fetcher).not.toHaveBeenCalled();
});

test('payment expiration hides checkout immediately while the authoritative refresh is stalled', async () => {
  const idle = display(null);
  await advance(1);
  const queryTimers = vi.getTimerCount();
  idle.unmount();
  await advance(0);
  fetcher.mockReturnValue(new Promise(() => {}));
  display(2000);
  await advance(1);
  expect(vi.getTimerCount() - queryTimers).toBe(1);
  expect(screen.getByRole('link', { name: 'Go to payment' })).toBeVisible();
  await advance(1999);
  expect(screen.queryByRole('link', { name: 'Go to payment' })).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(1);
});
