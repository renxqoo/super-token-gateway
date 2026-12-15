import { ConsoleTestToaster } from '../../../../i18n/testing/console-provider';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, test } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import { ConsoleTestProvider, testMessages } from '../../../../i18n/testing/console-provider';
import { PaymentReturnPrompt } from '../payment-return-prompt';

test('payment return asks for confirmation in a dismissible toast', async () => {
  render(
    <ConsoleTestProvider>
      <PaymentReturnPrompt />
    </ConsoleTestProvider>,
  );
  const dialog = await screen.findByRole('status', { name: 'Have you completed your payment?' });
  expect(within(dialog).getByRole('link', { name: 'View order status' })).toHaveAttribute(
    'href',
    '/console/billing?tab=orders',
  );
  expect(within(dialog).getByRole('button', { name: 'Not paid' })).toBeVisible();
  fireEvent.mouseEnter(screen.getByRole('region'));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Dismiss notification' }));
  await waitFor(() =>
    expect(
      screen.queryByRole('status', { name: 'Have you completed your payment?' }),
    ).not.toBeInTheDocument(),
  );
});

test('the published cn locale renders payment UI without crashing and keeps cn order links', async () => {
  render(
    <NextIntlClientProvider locale="cn" messages={testMessages.zh} timeZone="UTC">
      <ConsoleTestToaster>
        <PaymentReturnPrompt />
      </ConsoleTestToaster>
    </NextIntlClientProvider>,
  );
  const dialog = await screen.findByRole('status', { name: '是否已完成付款？' });
  expect(within(dialog).getByRole('link', { name: '查看订单状态' })).toHaveAttribute(
    'href',
    '/cn/console/billing?tab=orders',
  );
});
