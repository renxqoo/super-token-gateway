import { expect, test } from 'vitest';
import { isStripeQuantity, trustedStripeCheckoutUrl } from '../stripe-values';

test.each([
  [2, true],
  [10000, true],
  [1, false],
  [10001, false],
  [2.5, false],
  ['2', false],
  [Number.MAX_SAFE_INTEGER + 1, false],
])('native purchase quantity %j enforces integer boundaries', (input, expected) => {
  expect(isStripeQuantity(input, 2)).toBe(expected);
});

test.each(['c', 'g'])(
  'a valid /%s/pay/ Stripe URL is not rejected and retains query and fragment',
  (path) => {
    const url = `https://checkout.stripe.com/${path}/pay/cs_live_contract?locale=en#fidkdWxOYHwnPyd1blpxYHZxWjA0`;
    expect(trustedStripeCheckoutUrl(url)).toBe(url);
  },
);

test.each([
  null,
  '',
  'http://checkout.stripe.com/c/pay/cs_live_contract',
  'https://checkout.stripe.com.evil.example/c/pay/cs_live_contract',
  'https://evil.example/c/pay/cs_live_contract',
  'https://user@checkout.stripe.com/c/pay/cs_live_contract',
  'https://checkout.stripe.com:444/c/pay/cs_live_contract',
  'https://checkout.stripe.com/c/pay/',
  'https://checkout.stripe.com/pay/cs_live_contract',
  'https://checkout.stripe.com/c/pay//',
  'https://checkout.stripe.com/c/pay/../other',
  'http://checkout.stripe.com/g/pay/cs_live_contract',
  'https://checkout.stripe.com.evil.example/g/pay/cs_live_contract',
  'https://evil.example/g/pay/cs_live_contract',
  'https://user:password@checkout.stripe.com/g/pay/cs_live_contract',
  'https://checkout.stripe.com:444/g/pay/cs_live_contract',
  'https://checkout.stripe.com/g/pay/',
  'https://checkout.stripe.com/g/pay//',
  'https://checkout.stripe.com/g/pay/../other',
  'https://checkout.stripe.com/g/pay/%2e%2e/other',
  'https://checkout.stripe.com/g/pay/cs_live_contract\n',
  'https://checkout.stripe.com/g/pay/\tcs_live_contract',
  `https://checkout.stripe.com/g/pay/${'a'.repeat(8192)}`,
  ' https://checkout.stripe.com/c/pay/cs_live_contract',
  'https://checkout.stripe.com/c/pay/cs_live_contract\n',
  'https://checkout.stripe.com/c/pay/\tcs_live_contract',
  'https://checkout.stripe.com\\evil.example/c/pay/cs_live_contract',
  `https://checkout.stripe.com/c/pay/${'a'.repeat(8192)}`,
])('untrusted Stripe URL cannot be navigated: %j', (url) => {
  expect(trustedStripeCheckoutUrl(url)).toBeNull();
});
