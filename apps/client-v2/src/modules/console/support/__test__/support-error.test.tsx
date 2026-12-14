import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { SupportError } from '../support-error';

test('an inherited property name as a support error code still shows the upstream rejection', () => {
  render(
    <ConsoleTestProvider>
      <SupportError
        error={{ kind: 'business', upstreamCode: '__proto__', message: 'Ticket was rejected' }}
      />
    </ConsoleTestProvider>,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('Ticket was rejected');
});
