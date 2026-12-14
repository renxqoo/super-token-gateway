import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import type { Locale } from '../../../../i18n/locale-registry';
import {
  NavigationStateProvider,
  useNavigationState,
  usePrepareNavigation,
} from '../../../../lib/navigation-state';
import { stripeActions, stripeCapabilities } from './stripe-ui-fixtures';
import { StripeTopupHarness } from './topup-harness';

vi.mock('../../account', () => ({
  useConsoleAccount: () => ({ id: '42', issuer: 'core-a' }),
  useConsoleErrorRecovery: vi.fn(),
}));

function display(locale: Locale = 'en') {
  const stripe = stripeActions();
  const view = render(
    <NavigationStateProvider>
      <ConsoleTestProvider initialLocale={locale}>
        <StripeTopupHarness
          actions={stripe}
          initial={{ ok: true, data: stripeCapabilities }}
          scope="topup-input-precision"
        />
      </ConsoleTestProvider>
    </NavigationStateProvider>,
  );
  return { stripe, ...view };
}

function enter(value: string) {
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value } });
  return input;
}

test('typing a third decimal digit preserves the two-digit amount without an error', async () => {
  display();
  const user = userEvent.setup();
  const input = screen.getByRole('textbox');
  await user.clear(input);
  await user.type(input, '20.125');
  expect(input).toHaveValue('20.12');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await user.keyboard('{Backspace}');
  expect(input).toHaveValue('20.1');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('pasting an over-precision amount leaves the previous amount intact', async () => {
  display('de');
  const user = userEvent.setup();
  const input = screen.getByRole('textbox');
  await user.clear(input);
  await user.type(input, '20,19');
  if (!(input instanceof HTMLInputElement)) throw new Error('Missing amount input');
  input.select();
  await user.paste('21,123');
  expect(input).toHaveValue('20,19');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test.each([
  ['en', '20.001'],
  ['ar', '٢٠٫٠٠١'],
] as const)(
  'over-precision %s input %s never reaches the quote as a different amount',
  (locale, value) => {
    const f = display(locale);
    const input = enter(value);
    expect(input).toHaveValue('');
    expect(input).toHaveAttribute('aria-invalid', 'false');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Visa/ })).not.toBeInTheDocument();
    expect(f.stripe.preview).not.toHaveBeenCalled();
  },
);

function PreviousCustomAmount() {
  const draft = { value: '20.123', locale: 'en' };
  useNavigationState('billing.amount', draft, (value): value is typeof draft => value === draft);
  useNavigationState(
    'billing.custom',
    true,
    (value): value is boolean => typeof value === 'boolean',
  );
  const prepare = usePrepareNavigation();
  return <button onClick={() => prepare('/de/console/billing')}>Navigate to German</button>;
}

test('a restored amount that actually contains three decimals shows the precision warning until corrected', () => {
  const originalPath = window.location.href;
  const previous = render(
    <NavigationStateProvider>
      <PreviousCustomAmount />
    </NavigationStateProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Navigate to German' }));
  previous.unmount();
  window.history.replaceState({}, '', '/de/console/billing');
  const { stripe, unmount } = display('de');
  try {
    const input = screen.getByRole('textbox');
    expect(input).toHaveValue('20.123');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('bis zu 2 Nachkommastellen');
    expect(stripe.preview).not.toHaveBeenCalled();
    enter('20,12');
    expect(input).toHaveValue('20,12');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  } finally {
    unmount();
    window.history.replaceState({}, '', originalPath);
  }
});
