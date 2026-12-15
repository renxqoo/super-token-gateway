import { WalletQueryTestProvider, walletSnapshot } from '../testing/wallet-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { BillingPage, paymentSnapshot } from '../testing/payment-query';
import type { AuthResult } from '../../../auth';
import type { PaymentActions, PaymentCapabilities } from '../payment-contract';
import type { StripeCapabilities } from '../stripe-contract';
import { stripeAttemptScope, hasStripeAttempt } from '../stripe-attempt-storage';
import { paymentIntentScope, readPaymentIntent } from '../payment-intent-storage';
import { capabilities, order, wallet as walletFixture } from './payment-fixtures';
import { mockCheckoutTab } from './payment-tab-fixture';
import {
  stripeActions,
  stripeCapabilities,
  stripeCheckout,
  stripePage,
  createdCheckout,
} from './stripe-ui-fixtures';

const wallet = { ...walletFixture, userId: '42' };
const owner = { id: '42', issuer: 'core-a' };
vi.mock('../../account', () => ({
  useConsoleAccount: () => ({ id: '42', issuer: 'core-a' }),
  useConsoleErrorRecovery: vi.fn(),
}));
beforeEach(() => {
  sessionStorage.clear();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
});

test.each(['stripe', 'nowpayments'] as const)(
  '%s keeps its creation lock and accepts a successful checkout across an authorized RSC snapshot',
  async (provider) => {
    const stripe = stripeActions();
    const nextStripe = Promise.withResolvers<Awaited<ReturnType<typeof stripe.create>>>();
    stripe.create.mockReturnValue(nextStripe.promise);
    const nextNow = Promise.withResolvers<Awaited<ReturnType<PaymentActions['create']>>>();
    const now = {
      create: vi.fn<PaymentActions['create']>().mockReturnValue(nextNow.promise),
      capabilities: vi.fn().mockResolvedValue({ ok: true, data: capabilities }),
    };
    const popup = mockCheckoutTab();
    const content = () => (
      <ConsoleTestProvider>
        <WalletQueryTestProvider
          owner={owner}
          read={vi.fn().mockResolvedValue({ ok: true, data: wallet })}
        >
          <BillingPage
            wallet={walletSnapshot({ ok: true, data: wallet })}
            orders={paymentSnapshot({ ok: true, data: stripePage }, owner)}
            capabilities={{ ok: true, data: { ...capabilities } }}
            actions={now}
            stripeCapabilities={{ ok: true, data: { ...stripeCapabilities } }}
            stripeActions={stripe}
            loadPreview={stripe.preview}
          />
        </WalletQueryTestProvider>
      </ConsoleTestProvider>
    );
    const view = render(content());
    if (provider === 'stripe') {
      fireEvent.change(screen.getByRole('textbox', { name: 'Amount (USD)' }), {
        target: { value: '25' },
      });
      const cta = screen.getByRole('button', { name: /Visa/i });
      await waitFor(() => expect(cta).toBeEnabled());
      fireEvent.click(cta);
      await waitFor(() => expect(stripe.create).toHaveBeenCalledOnce());
    } else {
      fireEvent.click(screen.getByRole('button', { name: '$25' }));
      const cta = screen.getByRole('button', { name: /Stablecoin/i });
      await waitFor(() => expect(cta).toBeEnabled());
      fireEvent.click(cta);
      fireEvent.click(await screen.findByRole('button', { name: 'USDT · TRON (TRC20)' }));
      await waitFor(() => expect(now.create).toHaveBeenCalledOnce());
    }
    view.rerender(content());
    const otherMethod = screen.getByRole('button', {
      name: provider === 'stripe' ? /Stablecoin/i : /Visa/i,
    });
    expect(otherMethod).toBeDisabled();
    fireEvent.click(otherMethod);
    expect(screen.getByRole('button', { name: /Visa/i })).toBeDisabled();
    await act(async () => {
      if (provider === 'stripe') {
        nextStripe.resolve({ ok: true, data: createdCheckout(25) });
        await nextStripe.promise;
      } else {
        nextNow.resolve({ ok: true, data: { order, reused: false } });
        await nextNow.promise;
      }
    });
    await waitFor(() =>
      expect(popup.replace).toHaveBeenCalledExactlyOnceWith(
        provider === 'stripe' ? stripeCheckout : order.checkoutUrl,
      ),
    );
    expect(provider === 'stripe' ? stripe.create : now.create).toHaveBeenCalledOnce();
  },
);

test.each(['stripe', 'nowpayments'] as const)(
  '%s rejects a late checkout after identity denial even after reauthorization while retaining its marker and lock',
  async (provider) => {
    const stripe = stripeActions();
    const nextStripe = Promise.withResolvers<Awaited<ReturnType<typeof stripe.create>>>();
    stripe.create.mockReturnValue(nextStripe.promise);
    const nextNow = Promise.withResolvers<Awaited<ReturnType<PaymentActions['create']>>>();
    const now = {
      create: vi.fn<PaymentActions['create']>().mockReturnValue(nextNow.promise),
      capabilities: vi.fn().mockResolvedValue({ ok: true, data: capabilities }),
    };
    const popup = mockCheckoutTab();
    const content = (denied: boolean) => {
      const nowInitial: AuthResult<PaymentCapabilities> = denied
        ? { ok: false, error: { kind: 'forbidden' } }
        : { ok: true, data: capabilities };
      const stripeInitial: AuthResult<StripeCapabilities> = denied
        ? { ok: false, error: { kind: 'forbidden' } }
        : { ok: true, data: stripeCapabilities };
      return (
        <ConsoleTestProvider>
          <WalletQueryTestProvider
            owner={owner}
            read={vi.fn().mockResolvedValue({ ok: true, data: wallet })}
          >
            <BillingPage
              wallet={walletSnapshot({ ok: true, data: wallet })}
              orders={paymentSnapshot({ ok: true, data: stripePage }, owner)}
              capabilities={nowInitial}
              actions={now}
              stripeCapabilities={stripeInitial}
              stripeActions={stripe}
              loadPreview={stripe.preview}
            />
          </WalletQueryTestProvider>
        </ConsoleTestProvider>
      );
    };
    const view = render(content(false));
    if (provider === 'stripe') {
      fireEvent.change(screen.getByRole('textbox', { name: 'Amount (USD)' }), {
        target: { value: '25' },
      });
      const cta = screen.getByRole('button', { name: /Visa/i });
      await waitFor(() => expect(cta).toBeEnabled());
      fireEvent.click(cta);
      await waitFor(() => expect(stripe.create).toHaveBeenCalledOnce());
    } else {
      fireEvent.click(screen.getByRole('button', { name: '$25' }));
      const cta = screen.getByRole('button', { name: /Stablecoin/i });
      await waitFor(() => expect(cta).toBeEnabled());
      fireEvent.click(cta);
      fireEvent.click(await screen.findByRole('button', { name: 'USDT · TRON (TRC20)' }));
    }
    await waitFor(() =>
      expect(provider === 'stripe' ? stripe.create : now.create).toHaveBeenCalledOnce(),
    );
    view.rerender(content(true));
    expect(screen.queryByRole('button', { name: /Stablecoin/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Amount (USD)' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Visa/i })).not.toBeInTheDocument();
    view.rerender(content(false));
    await act(async () => {
      if (provider === 'stripe') {
        nextStripe.resolve({ ok: true, data: createdCheckout(25) });
        await nextStripe.promise;
      } else {
        nextNow.resolve({ ok: true, data: { order, reused: false } });
        await nextNow.promise;
      }
    });
    expect(popup.replace).not.toHaveBeenCalled();
    expect(popup.close).toHaveBeenCalled();
    expect(provider === 'stripe' ? stripe.create : now.create).toHaveBeenCalledOnce();
    if (provider === 'stripe') expect(hasStripeAttempt(stripeAttemptScope(owner))).toBe(true);
    else
      expect(readPaymentIntent(paymentIntentScope(owner))).toMatchObject({
        amountUsdCents: '2500',
      });
  },
);
