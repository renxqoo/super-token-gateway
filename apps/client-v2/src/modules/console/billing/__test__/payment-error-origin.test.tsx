import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { PaymentError } from '../payment-error';

test('a rejected checkout method tells the user the selected payment method is unavailable', () => {
  render(
    <ConsoleTestProvider>
      <PaymentError
        error={{ kind: 'business', httpStatus: 400, upstreamCode: 'invalid_checkout_request' }}
      />
    </ConsoleTestProvider>,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('This payment method could not be loaded.');
});

test('Origin denial names the unauthorized site address instead of a generic payment failure', () => {
  render(
    <ConsoleTestProvider>
      <PaymentError error={{ kind: 'forbidden', httpStatus: 403, upstreamCode: 'origin_denied' }} />
    </ConsoleTestProvider>,
  );
  expect(screen.getByRole('alert')).toHaveTextContent(
    'This site address is not authorized for payments.',
  );
});

test('an inherited property name as a payment error code still shows the upstream rejection', () => {
  render(
    <ConsoleTestProvider>
      <PaymentError
        error={{ kind: 'business', upstreamCode: '__proto__', message: 'Payment was rejected' }}
      />
    </ConsoleTestProvider>,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('Payment was rejected');
});
