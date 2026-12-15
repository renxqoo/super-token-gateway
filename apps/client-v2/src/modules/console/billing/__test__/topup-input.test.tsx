import { checkoutFor } from './checkout-controls';
import { ConsoleTestToaster } from '../../../../i18n/testing/console-provider';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import {
  NavigationStateProvider,
  NavigationStateScopeProvider,
  usePrepareNavigation,
  useNavigationState,
} from '../../../../lib/navigation-state';
import { testMessages } from '../../../../i18n/testing/locale-provider';
import { PaymentTopupPanel } from '../testing/payment-query';
import { paymentIntentScope, savePaymentIntent } from '../payment-intent-storage';
import { capabilities } from './payment-fixtures';
import { cardPurchase, previewData, stripeActions, stripeCapabilities } from './stripe-ui-fixtures';
import { mockCheckoutTab } from './payment-tab-fixture';

const owner = { id: '42', issuer: 'core-a' };
vi.mock('../../account', () => ({
  useConsoleAccount: () => owner,
  useConsoleErrorRecovery: vi.fn(),
}));
beforeEach(() => {
  sessionStorage.clear();
  mockCheckoutTab();
});

function display(locale = 'en') {
  const stripe = stripeActions();
  const now = {
    capabilities: vi.fn(),
    create: vi.fn(),
  };
  function content(nextLocale = locale) {
    return (
      <NextIntlClientProvider
        locale={nextLocale}
        messages={testMessages[nextLocale]}
        timeZone="UTC"
      >
        <ConsoleTestToaster>
          <PaymentTopupPanel
            capabilities={{ ok: true, data: { ...capabilities, minAmountUsdCents: '1500' } }}
            actions={now}
            stripeCapabilities={{ ok: true, data: stripeCapabilities }}
            stripeActions={stripe}
            loadPreview={stripe.preview}
            scope="topup-input"
          />
        </ConsoleTestToaster>
      </NextIntlClientProvider>
    );
  }
  return { ...render(content()), content, stripe, now };
}

function readyCard() {
  return waitFor(() => expect(checkoutFor('card')).toBeEnabled());
}
function enter(value: string) {
  const input = screen.getByRole('textbox');
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value } });
  return input;
}

test.each([25, 1000, 5000])(
  'typing USD %i keeps custom mode and checks out for that amount',
  async (amount) => {
    const { stripe } = display();
    fireEvent.click(screen.getByRole('button', { name: '$10' }));
    const input = enter(String(amount));
    const presets = within(screen.getByRole('group', { name: 'Choose a payment amount' }));
    expect(presets.queryAllByRole('button', { pressed: true })).toHaveLength(0);
    expect(input).toHaveValue(String(amount));
    await readyCard();
    fireEvent.click(checkoutFor('card'));
    await waitFor(() =>
      expect(stripe.create).toHaveBeenCalledExactlyOnceWith(cardPurchase(amount)),
    );
  },
);

function PrepareLanguageNavigation() {
  const prepare = usePrepareNavigation();
  return (
    <button
      onClick={() => {
        prepare('/de/console/billing');
      }}
    >
      Navigate to German
    </button>
  );
}

function PreviousPreset() {
  const previous = { value: '25', locale: 'en' };
  useNavigationState(
    'billing.amount',
    previous,
    (value): value is typeof previous => value === previous,
  );
  useNavigationState(
    'billing.custom',
    false,
    (value): value is boolean => typeof value === 'boolean',
  );
  return <PrepareLanguageNavigation />;
}

test('a restored $25 preset remains visible as a custom amount after the preset list changes', () => {
  const old = render(
    <NavigationStateProvider>
      <PreviousPreset />
    </NavigationStateProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Navigate to German' }));
  old.unmount();
  window.history.replaceState({}, '', '/de/console/billing');
  const stripe = stripeActions();
  const restored = render(
    <NavigationStateProvider>
      <NextIntlClientProvider locale="de" messages={testMessages.de} timeZone="UTC">
        <ConsoleTestToaster>
          <PaymentTopupPanel
            capabilities={{ ok: true, data: capabilities }}
            actions={{ create: vi.fn(), capabilities: vi.fn() }}
            stripeCapabilities={{ ok: true, data: stripeCapabilities }}
            stripeActions={stripe}
            loadPreview={stripe.preview}
            scope="restored-preset"
          />
        </ConsoleTestToaster>
      </NextIntlClientProvider>
    </NavigationStateProvider>,
  );
  try {
    expect(screen.getByRole('textbox')).toHaveValue('25,00');
    expect(checkoutFor('crypto')).toBeEnabled();
  } finally {
    restored.unmount();
    window.history.replaceState({}, '', '/');
  }
});

test.each([
  ['account:42', true],
  ['account:99', false],
] as const)(
  'language navigation rebuilds %s with the custom draft only for its original account',
  (nextScope, restored) => {
    window.history.replaceState({}, '', '/en/console/billing');
    const stripe = stripeActions();
    const content = (locale: string, scope = 'account:42') => (
      <NavigationStateProvider>
        <NavigationStateScopeProvider scope={scope}>
          <NextIntlClientProvider locale={locale} messages={testMessages[locale]} timeZone="UTC">
            <ConsoleTestToaster>
              <PaymentTopupPanel
                capabilities={{ ok: true, data: capabilities }}
                actions={{ create: vi.fn(), capabilities: vi.fn() }}
                stripeCapabilities={{ ok: true, data: stripeCapabilities }}
                stripeActions={stripe}
                loadPreview={stripe.preview}
                scope="navigation-input"
              />
              <PrepareLanguageNavigation />
            </ConsoleTestToaster>
          </NextIntlClientProvider>
        </NavigationStateScopeProvider>
      </NavigationStateProvider>
    );
    const first = render(content('en'));
    enter('21.00');
    fireEvent.click(screen.getByRole('button', { name: 'Navigate to German' }));
    first.unmount();
    window.history.replaceState({}, '', '/de/console/billing');
    const second = render(content('de', nextScope));
    if (restored) {
      expect(screen.getByRole('textbox')).toHaveValue('21,00');
      expect(checkoutFor('crypto')).toBeEnabled();
    } else {
      expect(screen.getByRole('textbox')).toHaveValue('');
      expect(screen.getByRole('button', { name: '$50' })).toHaveAttribute('aria-pressed', 'false');
    }
    expect(stripe.create).not.toHaveBeenCalled();
    expect(stripe.preview).not.toHaveBeenCalled();
    second.unmount();
    window.history.replaceState({}, '', '/');
  },
);

test('typing a decimal point does not announce an error before the amount is finished', async () => {
  const { stripe } = display();
  stripe.preview.mockImplementation((input) => {
    const data = previewData(input);
    if (data.methods.stripe?.ok) data.methods.stripe.data.checkoutRequest.amount = 4;
    return Promise.resolve({ ok: true, data });
  });
  const user = userEvent.setup();
  const input = screen.getByRole('textbox');
  await user.click(input);
  await user.clear(input);
  await user.type(input, '20.');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Visa/ })).not.toBeInTheDocument();
  await user.tab();
  expect(screen.getByRole('alert')).toHaveTextContent('Review the amount');
  expect(screen.getByRole('alert')).not.toHaveTextContent('decimal places');
  await user.click(input);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await user.type(input, '05');
  await user.tab();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await readyCard();
});

test('typing a matching custom amount clears the preset selection and preserves the focused input', async () => {
  display();
  const user = userEvent.setup();
  const preset = screen.getByRole('button', { name: '$20' });
  await user.click(preset);
  expect(preset).toHaveAttribute('aria-pressed', 'true');
  const input = screen.getByRole('textbox');
  await user.clear(input);
  await user.type(input, '20.00');
  expect(input).toHaveValue('20.00');
  expect(input).toHaveFocus();
  expect(preset).toHaveAttribute('aria-pressed', 'false');
});

test('Stripe leaves fractional USD and price-dependent purchase limits to the backend preview', async () => {
  const f = display();
  f.stripe.preview.mockResolvedValue({
    ok: false,
    error: { kind: 'business', httpStatus: 400, message: 'Amount must match the Stripe price' },
  });
  const input = enter('15.01');
  fireEvent.blur(input);
  expect(input).toHaveAttribute('aria-invalid', 'false');
  const amountField = screen.getByRole('textbox', { name: 'Amount (USD)' }).parentElement;
  if (!amountField) throw new Error('Missing amount field');
  expect(await within(amountField).findByText('Amount must match the Stripe price')).toBeVisible();
  expect(document.querySelector('[data-slot="toast"]')).not.toBeInTheDocument();
  expect(input).toHaveValue('15.01');
  expect(checkoutFor('card')).toBeDisabled();
  expect(f.stripe.create).not.toHaveBeenCalled();
});

test('the stablecoin threshold preserves the entered amount and leaves card payments available', async () => {
  display();
  const input = enter('14.00');
  fireEvent.blur(input);
  expect(input).toHaveValue('14.00');
  const crypto = checkoutFor('crypto');
  expect(crypto).toBeDisabled();
  expect(crypto).toHaveAccessibleDescription(/Enter an amount of at least \$15\.00/);
  expect(crypto).toHaveTextContent('Enter an amount of at least $15.00');
  expect(input).toHaveAttribute('aria-invalid', 'false');
  await readyCard();
});

test.each([
  ['1000000.00', '100000000'],
  ['3123123123123123', '312312312312312300'],
])(
  'large formatted amount %s reaches Core preview without a client monetary ceiling',
  async (value, cents) => {
    const f = display('zh');
    f.stripe.preview.mockResolvedValue({
      ok: false,
      error: { kind: 'business', httpStatus: 400, upstreamCode: 'invalid_amount' },
    });
    const input = enter(value);
    fireEvent.blur(input);
    expect(input).toHaveValue(value);
    await waitFor(() =>
      expect(f.stripe.preview).toHaveBeenCalledWith({
        amountUsdCents: cents,
        payCurrency: 'usdttrc20',
        providers: ['stripe'],
      }),
    );
    expect(checkoutFor('card')).toBeDisabled();
    expect(f.stripe.create).not.toHaveBeenCalled();
  },
);

test.each([
  ['en', '1,23'],
  ['de', '20.01'],
])('malformed localized %s input %s never rounds into a payable request', (locale, value) => {
  const f = display(locale);
  const input = enter(value);
  fireEvent.blur(input);
  expect(input).toHaveValue(value);
  expect(input).toHaveAttribute('aria-invalid', 'true');
  expect(screen.queryByRole('button', { name: /Visa/ })).not.toBeInTheDocument();
  expect(f.now.create).not.toHaveBeenCalled();
  expect(f.stripe.preview).not.toHaveBeenCalled();
});

test.each([
  ['de', '20,00', 20],
  ['en', '1,000.00', 1000],
  ['ar', '٢٠٫٠٠', 20],
  ['en', ' 020.00 ', 20],
])(
  'localized %s input %s sends the exact Stripe purchase without rewriting the draft',
  async (locale, value, quantity) => {
    const f = display(locale);
    f.stripe.preview.mockResolvedValue({
      ok: true,
      data: previewData({ amountUsdCents: String(quantity * 100), payCurrency: 'usdttrc20' }),
    });
    const input = enter(value);
    fireEvent.blur(input);
    await readyCard();
    fireEvent.click(checkoutFor('card'));
    await waitFor(() =>
      expect(f.stripe.preview).toHaveBeenCalledWith({
        amountUsdCents: String(quantity * 100),
        payCurrency: 'usdttrc20',
        providers: ['stripe'],
      }),
    );
    await waitFor(() =>
      expect(f.stripe.create).toHaveBeenCalledExactlyOnceWith(cardPurchase(quantity)),
    );
    expect(input).toHaveValue(value);
  },
);

test('language changes never reinterpret an invalid comma draft as a different payable amount', () => {
  const f = display();
  enter('12,34');
  f.rerender(f.content('de'));
  expect(screen.getByRole('textbox')).toHaveValue('12,34');
  expect(screen.queryByRole('button', { name: /Visa/ })).not.toBeInTheDocument();
  expect(f.stripe.preview).not.toHaveBeenCalled();
  expect(f.now.create).not.toHaveBeenCalled();
});

test('valid grouped input keeps the same purchase when the displayed decimal separator changes', async () => {
  const f = display();
  enter('20');
  enter('1,000.00');
  f.rerender(f.content('de'));
  expect(screen.getByRole('textbox')).toHaveValue('1000,00');
  f.stripe.preview.mockResolvedValue({
    ok: true,
    data: previewData({ amountUsdCents: String(1000 * 100), payCurrency: 'usdttrc20' }),
  });
  await readyCard();
  fireEvent.click(checkoutFor('card'));
  await waitFor(() => expect(f.stripe.create).toHaveBeenCalledExactlyOnceWith(cardPurchase(1000)));
});

test('German recovery preserves the original NOWPayments cents rather than interpreting a decimal as grouping', async () => {
  savePaymentIntent(paymentIntentScope(owner), {
    key: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    amountUsdCents: '2001',
    payCurrency: 'usdttrc20',
  });
  const f = display('de');
  expect(screen.getByRole('textbox')).toHaveValue('');
  expect(screen.getByText(/20,01.*TRON/)).toBeVisible();
  expect(screen.queryByRole('button', { name: /Visa/ })).not.toBeInTheDocument();
  f.now.create.mockResolvedValue({ ok: false, error: { kind: 'timeout' } });
  fireEvent.click(screen.getByRole('button', { name: testMessages.de.payments.resumePayment }));
  await act(async () => {
    await Promise.resolve();
  });
  expect(f.now.create).toHaveBeenCalledWith({
    key: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    amountUsdCents: '2001',
    payCurrency: 'usdttrc20',
  });
});

test.each(['de', 'fr', 'es', 'pt', 'ru', 'id'])(
  'a preset in %s stays payable and quotes the exact USD cents',
  async (locale) => {
    const f = display(locale);
    fireEvent.click(screen.getByRole('button', { name: '$25' }));
    expect(screen.getByRole('textbox')).toHaveValue('25,00');
    await readyCard();
    expect(f.stripe.preview).toHaveBeenCalledWith({
      amountUsdCents: '2500',
      providers: ['stripe'],
      payCurrency: 'usdttrc20',
    });
  },
);
