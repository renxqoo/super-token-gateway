import { expect, test } from './support/browser-fixture';
import { signInForTest } from './support/login-auth-test-user';
import { isRecord } from '../src/lib/validation';
import type { Page } from '@playwright/test';
import { controlStripe } from './support/stripe-control';

test('a new amount can show its quote while the earlier Stripe response is held', async ({
  page,
}) => {
  const credentials = await signInForTest(page, '/console/billing');
  const requests = observePreviewProviders(page);
  await controlStripe(page.request, credentials, {
    action: 'configure',
    settings: { quoteMode: 'hold' },
  });
  await page.getByRole('button', { name: '$20', exact: true }).click();
  await expect
    .poll(async () => (await controlStripe(page.request, credentials)).held.quote)
    .toBe(1);
  const card = page.getByRole('button', { name: 'Stripe (Visa, Mastercard)', exact: true });
  await expect(card.getByText('$20.00', { exact: true })).toHaveCount(0);
  await controlStripe(page.request, credentials, {
    action: 'configure',
    settings: { quoteMode: 'normal' },
  });
  await page.getByRole('button', { name: '$50', exact: true }).click();
  await expect(card.getByText('$50.00', { exact: true })).toBeVisible();
  await expect(card).toHaveAccessibleDescription('Payment amount $50.00 Expected 5,000 credits');
  await expect.poll(() => requests.filter((provider) => provider === 'nowpayments').length).toBe(2);
  expect(requests.filter((provider) => provider === 'stripe')).toHaveLength(2);
  expect(requests.filter((provider) => provider === 'wechat')).toHaveLength(2);
  const result = await controlStripe(page.request, credentials, {
    action: 'release',
    operation: 'quote',
  });
  await expect(card).toHaveAccessibleDescription('Payment amount $50.00 Expected 5,000 credits');
  expect(result.metrics.quoteCount).toBe(2);
  expect(result.metrics.payCount).toBe(0);
  expect(result.orders).toHaveLength(0);
});

test('choosing a non-default network quotes only that network before creation and refreshes the form afterwards', async ({
  page,
}) => {
  const credentials = await signInForTest(page);
  await page.goto('/console/billing');
  const requests = observePreviewProviders(page);
  await page.getByRole('button', { name: '$20', exact: true }).click();
  const card = page.getByRole('button', { name: 'Stripe (Visa, Mastercard)', exact: true });
  await expect(card).toHaveAccessibleDescription('Payment amount $20.00 Expected 2,000 credits');
  const stablecoins = page.getByRole('button', { name: /Stablecoin/ });
  await expect(stablecoins.getByText('$20.00', { exact: true })).toBeVisible();
  await expect(stablecoins).toHaveAccessibleDescription(/\$20\.00/);
  await stablecoins.click();
  expect((await controlStripe(page.request, credentials)).metrics.payCount).toBe(0);
  await page
    .context()
    .route('https://nowpayments.io/payment/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: 'Hosted checkout' }),
    );
  const beforeCreation = page
    .waitForRequest(
      (request) =>
        new URL(request.url()).pathname === '/console/billing' && request.method() === 'POST',
    )
    .then(() => [...requests]);
  const opened = page.waitForEvent('popup');
  const networks = page.getByRole('dialog', { name: 'Choose currency and network', exact: true });
  await networks.getByRole('button', { name: 'USDC · Solana', exact: true }).click();
  await expect(networks).toBeHidden();
  const checkout = await opened;
  await expect(checkout).toHaveURL(/^https:\/\/nowpayments\.io\/payment\//);
  const quotes = await beforeCreation;
  expect(quotes.slice(0, 3).toSorted()).toEqual(['nowpayments', 'stripe', 'wechat']);
  expect(quotes.slice(3)).toEqual(['nowpayments']);
  await expect
    .poll(() => requests.slice(quotes.length).toSorted())
    .toEqual(['nowpayments', 'stripe', 'wechat']);
  await expect(card).toHaveAccessibleDescription('Payment amount $20.00 Expected 2,000 credits');
  expect((await controlStripe(page.request, credentials)).metrics.quoteCount).toBe(2);
  await checkout.close();
});

function observePreviewProviders(page: Page) {
  const providers: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname !== '/api/console/billing/preview') return;
    const body: unknown = request.postDataJSON();
    if (isRecord(body) && Array.isArray(body.providers) && typeof body.providers[0] === 'string')
      providers.push(body.wechat === true ? 'wechat' : body.providers[0]);
  });
  return providers;
}
