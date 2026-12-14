import { screen, waitFor } from '@testing-library/react';
import { expect } from 'vitest';
import { testMessages } from '../../../../i18n/testing/console-provider';

const cryptoNames = Object.values(testMessages).flatMap(({ consolePage }) =>
  consolePage ? [consolePage.billing.methodCryptoTitle] : [],
);
const methods = {
  card: 'Stripe (Visa, Mastercard)',
  crypto: (name: string) => cryptoNames.some((title) => name.startsWith(title)),
  wechat: /WeChat Pay|微信支付/,
  alipay: /alipay|支付宝|支付寶/i,
  google: 'Google Pay',
  apple: 'Apple Pay',
  paypal: 'PayPal',
};

export function checkoutFor(method: keyof typeof methods) {
  return screen.getByRole('button', { name: methods[method] });
}

export async function quotedCheckout(
  method: Parameters<typeof checkoutFor>[0],
  description: string | RegExp,
) {
  const checkout = checkoutFor(method);
  await waitFor(() => expect(checkout).toHaveAccessibleDescription(description));
  return checkout;
}
