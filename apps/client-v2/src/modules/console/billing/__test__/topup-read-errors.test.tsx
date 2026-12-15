import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import type { AuthResult } from '../../../auth';
import type { StripeCapabilities } from '../stripe-contract';
import { PaymentTopupPanel } from '../testing/payment-query';
import { stripeActions } from './stripe-ui-fixtures';

vi.mock('../../account', () => ({
  useConsoleAccount: () => ({ id: '42', issuer: 'core-a' }),
  useConsoleErrorRecovery: vi.fn(),
}));
function display(kind: 'network' | 'configuration' = 'network') {
  const now = { capabilities: vi.fn(), create: vi.fn() };
  const stripe = stripeActions();
  const nowFailure = { ok: false as const, error: { kind: 'network' as const } };
  function content(result: AuthResult<StripeCapabilities> = { ok: false, error: { kind } }) {
    return (
      <ConsoleTestProvider>
        <PaymentTopupPanel
          capabilities={nowFailure}
          actions={now}
          stripeCapabilities={result}
          stripeActions={stripe}
          loadPreview={stripe.preview}
          scope="read-errors"
        />
      </ConsoleTestProvider>
    );
  }
  return { ...render(content()), content, now, stripe };
}
test('common capability network failure has one global toast while both local states and the raw draft remain intact', () => {
  const f = display();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '20.00' } });
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(screen.queryByRole('button', { name: /Visa/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Stablecoin/ })).not.toBeInTheDocument();
  expect(screen.getByRole('textbox')).toHaveValue('20.00');
  expect(f.stripe.preview).not.toHaveBeenCalled();
  expect(f.now.create).not.toHaveBeenCalled();
});
test('different capability failures retain separate global feedback', () => {
  display('configuration');
  expect(screen.getAllByRole('alert')).toHaveLength(2);
});
test('a new failure round on either channel restores feedback even when the other channel still has the old equal failure', async () => {
  const f = display();
  fireEvent.mouseEnter(screen.getByRole('region'));
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  f.rerender(f.content({ ok: false, error: { kind: 'network' } }));
  await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(1));
  expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
  expect(f.stripe.create).not.toHaveBeenCalled();
});
