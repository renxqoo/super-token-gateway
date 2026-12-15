import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './support/browser-fixture';
import { signInForTest } from './support/login-auth-test-user';
import { controlStripe } from './support/stripe-control';

const evidence = resolve('output/verification/payment-entry-2026-11-10');

test.beforeEach(async ({ context }) => {
  if (process.env.ONEASTER_E2E_MODE === 'development') test.setTimeout(60000);
  await mkdir(evidence, { recursive: true });
  await context.route('https://checkout.stripe.com/g/pay/cs_test_fixture_*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<html><body>Isolated Stripe checkout</body></html>',
    }),
  );
});

async function enterFive(page: Page) {
  await page.goto('/console/billing');
  await expect(page.getByRole('tab')).toHaveCount(4);
  await page.getByRole('textbox', { name: 'Amount (USD)' }).fill('5');
}

function cardPayment(page: Page) {
  return page.getByRole('button', { name: /Visa/ });
}

async function expectQuote(page: Page, amount: string, credits: string) {
  await expect(cardPayment(page)).toContainText(credits);
  await expect(cardPayment(page)).toContainText(amount);
  await expect(cardPayment(page)).toBeEnabled();
}

function balance(page: Page) {
  return page.getByText('Balance', { exact: true }).locator('..');
}

test('Stripe backend purchase limits and confirmation of the displayed quote govern creation', async ({
  page,
}) => {
  const credentials = await signInForTest(page);
  await controlStripe(page.request, credentials, {
    action: 'configure',
    settings: { min: 3 },
  });
  await enterFive(page);
  const amount = page.getByRole('textbox', { name: 'Amount (USD)' });
  const submit = cardPayment(page);

  await amount.fill('');
  await expect(submit).toHaveCount(0);
  for (const value of ['2', '3.5', '10001']) {
    await amount.fill(value);
    await expect(submit).toBeDisabled();
  }
  await amount.fill('3');
  await expect(submit).toBeEnabled();
  await amount.fill('10000');
  await expect(submit).toBeEnabled();
  await expectQuote(page, '$10,000.00', '1,000,000');
  const beforeQuotes = (await controlStripe(page.request, credentials)).metrics.quoteCount;
  await controlStripe(page.request, credentials, {
    action: 'configure',
    settings: { quoteMode: 'hold' },
  });
  await amount.fill('5.00');
  await expect
    .poll(async () => (await controlStripe(page.request, credentials)).held.quote)
    .toBe(1);
  await expect(amount).toBeEnabled();
  await expect(submit).toBeDisabled();
  await expect(page.getByRole('button', { name: '$50', exact: true })).toBeEnabled();
  expect((await controlStripe(page.request, credentials)).metrics).toMatchObject({
    quoteCount: beforeQuotes + 1,
    payCount: 0,
  });
  await controlStripe(page.request, credentials, { action: 'release', operation: 'quote' });
  await expectQuote(page, '$5.00', '500');
  expect((await controlStripe(page.request, credentials)).metrics.payCount).toBe(0);
  const opened = page.waitForEvent('popup');
  await submit.click();
  const checkout = await opened;
  await expect(checkout).toHaveURL(/^https:\/\/checkout\.stripe\.com\/g\/pay\/cs_test_fixture_/);
  await expect(page.getByRole('button', { name: 'Confirm and go to payment' })).toHaveCount(0);
  expect((await controlStripe(page.request, credentials)).metrics).toMatchObject({
    payCount: 1,
  });
  await page.screenshot({ path: resolve(evidence, 'desktop-quote.png'), fullPage: true });
  await checkout.close();
});

test('entering a custom amount clears the preset and exposes only eligible direct payment actions', async ({
  page,
}) => {
  const credentials = await signInForTest(page, '/console/billing');
  await controlStripe(page.request, credentials, {
    action: 'configure',
    settings: { quoteCents: null },
  });
  const stripe = cardPayment(page);
  const stablecoins = page.getByRole('button', { name: /Stablecoin/ });
  const networks = page.getByRole('dialog', { name: 'Choose currency and network', exact: true });
  const coin = networks.getByRole('button', { name: 'USDC · Solana', exact: true });
  const amount = page.getByRole('textbox', { name: 'Amount (USD)' });
  const preset = page.getByRole('button', { name: '$25', exact: true });
  await expect(amount).toHaveValue('');
  await expect(stripe).toHaveCount(0);
  await expect(stablecoins).toHaveCount(0);
  await preset.click();
  await expect(stripe).toBeEnabled();
  await expect(stablecoins).toBeEnabled();
  await expect(preset).toHaveAttribute('aria-pressed', 'true');
  await stablecoins.click();
  await expect(coin).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(networks).toBeHidden();
  await expect(amount).toHaveValue('25.00');
  const largePreview = page.waitForRequest(
    (request) =>
      request.url().endsWith('/api/console/billing/preview') &&
      request.postDataJSON().amountUsdCents === '312312312312312300',
  );
  await amount.fill('3123123123123123');
  expect((await largePreview).postDataJSON()).toMatchObject({
    amountUsdCents: '312312312312312300',
    providers: ['stripe'],
  });
  await expect(preset).toHaveAttribute('aria-pressed', 'false');
  await expect(stablecoins).toBeDisabled();
  await expect(cardPayment(page)).toBeDisabled();
  await expect(networks).toBeHidden();
  await amount.fill('15.01');
  await expect(stablecoins).toBeEnabled();
  await expect(networks).toBeHidden();
  await stablecoins.click();
  await expect(coin).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(networks).toBeHidden();
  await expect(stripe).toBeDisabled();
  await expect(page.getByRole('main').getByRole('alert')).toHaveText(
    'Review the amount and try the original request again.',
  );
  await amount.fill('20.00');
  await expect(stablecoins).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Start payment', exact: true })).toHaveCount(0);
  const opened = page.waitForEvent('popup');
  await stripe.click();
  const checkout = await opened;
  await expect(checkout).toHaveURL(/^https:\/\/checkout\.stripe\.com\/g\/pay\/cs_test_fixture_/);
  await expectQuote(page, '$20.00', '2,000');
  await expect(amount).toHaveValue('20.00');
  expect((await controlStripe(page.request, credentials)).metrics.payCount).toBe(1);
  await checkout.close();
});

test('a pending Stripe quote opens no tab and requires a click once the purchase terms appear', async ({
  page,
}) => {
  const credentials = await signInForTest(page);
  await controlStripe(page.request, credentials, {
    action: 'configure',
    settings: { quoteMode: 'hold' },
  });
  await page.goto('/console/billing');
  await page.getByRole('button', { name: '$50', exact: true }).click();
  await expect(page.getByRole('button', { name: '$50', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect
    .poll(async () => (await controlStripe(page.request, credentials)).held.quote)
    .toBe(1);
  const stripe = cardPayment(page);
  await expect(stripe).toBeDisabled();
  await expect(stripe).toHaveAttribute('aria-busy', 'true');
  await expect(page.getByRole('button', { name: /Stablecoin/ })).toBeEnabled();
  await expect(stripe).not.toContainText('5,000');
  await page
    .getByRole('tabpanel', { name: 'Add credits' })
    .screenshot({ path: resolve(evidence, 'payment-quote-loading.png') });
  expect(page.context().pages()).toHaveLength(1);
  await controlStripe(page.request, credentials, { action: 'release', operation: 'quote' });
  await expectQuote(page, '$50.00', '5,000');
  expect((await controlStripe(page.request, credentials)).metrics).toMatchObject({
    quoteCount: 1,
    payCount: 0,
  });
  const retry = page.waitForEvent('popup');
  await cardPayment(page).click();
  const retried = await retry;
  await expect(retried).toHaveURL(/^https:\/\/checkout\.stripe\.com\/g\/pay\/cs_test_fixture_/);
  expect((await controlStripe(page.request, credentials)).metrics.payCount).toBe(1);
  await retried.close();
});

test('Stripe repeated payment clicks create once and a real popup return refreshes the wallet with history on its own page', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const credentials = await signInForTest(page);
  await controlStripe(page.request, credentials, {
    action: 'configure',
    settings: { payMode: 'hold' },
  });
  await enterFive(page);
  await expect(balance(page)).toContainText('123.4567');
  const opened = page.waitForEvent('popup');
  await cardPayment(page).dblclick();
  const checkout = await opened;
  await expect.poll(async () => (await controlStripe(page.request, credentials)).held.pay).toBe(1);
  const before = await controlStripe(page.request, credentials);
  expect(before.metrics.payCount).toBe(1);
  expect(before.orders).toHaveLength(1);
  expect(before.payBodies).toEqual([
    {
      amount: 5,
      payment_method: 'stripe',
      success_url: 'https://api.oneaster.ai/billing/return/success',
      cancel_url: 'https://api.oneaster.ai/billing/return/cancel',
    },
  ]);
  expect(await checkout.evaluate(() => window.opener)).toBeNull();
  await controlStripe(page.request, credentials, { action: 'release', operation: 'pay' });
  await expect(checkout).toHaveURL(/^https:\/\/checkout\.stripe\.com\/g\/pay\/cs_test_fixture_/);
  const tradeNo = before.orders[0].trade_no;
  const returnRead = checkout.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === '/api/console/billing/orders' &&
      url.searchParams.get('keyword') === tradeNo &&
      response.ok()
    );
  });
  await checkout.goto(new URL('/console/billing', page.url()).href);
  await returnRead;
  const receipt = checkout.getByRole('region', { name: 'Order details' });
  await expect(receipt).toHaveCount(0);
  await expect(checkout.getByRole('textbox', { name: 'Amount (USD)' })).toHaveValue('');
  await expect(checkout.getByText('Result pending. Refresh later.', { exact: true })).toHaveCount(
    0,
  );
  await expect(cardPayment(checkout)).toHaveCount(0);
  await expect(checkout.getByRole('table')).toHaveCount(0);
  await expect(balance(checkout)).toContainText('123.4567');
  expect((await controlStripe(page.request, credentials)).creditedMicro).toBe('0');
  await checkout.screenshot({ path: resolve(evidence, 'desktop-return.png'), fullPage: true });
  await checkout.getByRole('tab', { name: 'Payment history', exact: true }).click();
  await expect(receipt).toContainText(tradeNo);
  await expect(receipt.getByRole('status')).toContainText('We are checking the original order');
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(balance(page)).toContainText('123.4567');
  const originalReceipt = page.getByRole('region', { name: 'Order details' });
  await expect(originalReceipt).toHaveCount(0);
  await controlStripe(page.request, credentials, {
    action: 'status',
    orderId: before.orders[0].id,
    status: 'success',
  });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(balance(page)).toContainText('623.4567');
  await expect(originalReceipt).toHaveCount(0);
  await expect(page.getByRole('table')).toHaveCount(0);
  await expect(cardPayment(page)).toBeEnabled();
  await expect(page.getByText('Result pending. Refresh later.', { exact: true })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Payment history', exact: true }).click();
  await expect(originalReceipt.getByRole('status')).toContainText('Credited');
  await expect(originalReceipt.getByRole('status')).toContainText('500.0000');
  const history = page.getByRole('table', { name: 'Payment orders', exact: true });
  await expect(page.getByRole('tab')).toHaveCount(4);
  await expect(page.getByRole('table')).toHaveCount(1);
  await expect(history.locator('tbody tr')).toHaveCount(1);
  await expect(history).toContainText('500.00');
  await expect(history.getByRole('link')).toHaveCount(0);
  await expect(history.locator('time')).toHaveCount(2);
  await page.screenshot({ path: resolve(evidence, 'desktop-history.png'), fullPage: true });
  expect((await controlStripe(page.request, credentials)).metrics.payCount).toBe(1);
  expect(errors).toEqual([]);
  await checkout.close();
});

test('a disconnected Stripe payment leaves both tabs usable and only a new payment click creates another order', async ({
  page,
}) => {
  const credentials = await signInForTest(page);
  await controlStripe(page.request, credentials, {
    action: 'configure',
    settings: { payMode: 'disconnect' },
  });
  await enterFive(page);
  const opened = page.waitForEvent('popup');
  await cardPayment(page).click();
  const checkout = await opened;
  await expect.poll(() => checkout.isClosed()).toBe(true);
  const topup = page.getByRole('tab', { name: 'Add credits', exact: true });
  const historyTab = page.getByRole('tab', { name: 'Payment history', exact: true });
  const history = page.getByRole('table', { name: 'Payment orders' });
  const amount = page.getByRole('textbox', { name: 'Amount (USD)' });
  const unresolved = page.getByText(
    'The operation outcome is unknown. Check the original operation before trying again.',
  );
  await expect(topup).toHaveAttribute('aria-selected', 'true');
  await expect(amount).toHaveValue('5');
  const snapshot = await controlStripe(page.request, credentials);
  expect(snapshot.orders).toHaveLength(1);
  expect(snapshot.metrics.payCount).toBe(1);
  expect(snapshot.creditedMicro).toBe('0');
  await historyTab.click();
  await expect(history).toContainText(snapshot.orders[0].trade_no);
  await expect(unresolved).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Start another top up' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Order details' })).toHaveCount(0);
  await topup.click();
  await expect(amount).toBeVisible();
  await page.reload();
  await expect(topup).toHaveAttribute('aria-selected', 'true');
  await expect(amount).toHaveValue('');
  await expect(cardPayment(page)).toHaveCount(0);
  await expect(balance(page)).toContainText('123.4567');
  await controlStripe(page.request, credentials, {
    action: 'configure',
    settings: { payMode: 'normal' },
  });
  await amount.fill('20');
  await expectQuote(page, '$20.00', '2,000');
  expect((await controlStripe(page.request, credentials)).metrics.payCount).toBe(1);
  const nextPopup = page.waitForEvent('popup');
  await cardPayment(page).click();
  const nextCheckout = await nextPopup;
  await expect(nextCheckout).toHaveURL(
    /^https:\/\/checkout\.stripe\.com\/g\/pay\/cs_test_fixture_/,
  );
  await expect(topup).toHaveAttribute('aria-selected', 'true');
  const latest = await controlStripe(page.request, credentials);
  expect(latest.payBodies.map((purchase) => purchase.amount)).toEqual([5, 20]);
  await nextCheckout.close();
  await page.context().clearCookies();
  const other = await signInForTest(page, '/console/billing');
  await expect(topup).toHaveAttribute('aria-selected', 'true');
  await expect(amount).toHaveValue('');
  await historyTab.click();
  await expect(page.getByRole('cell', { name: 'No orders.', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Order details' })).toHaveCount(0);
  await expect(unresolved).toHaveCount(0);
  expect((await controlStripe(page.request, other)).metrics.payCount).toBe(0);
  expect((await controlStripe(page.request, credentials)).metrics.payCount).toBe(2);
});

test('an HTTP 200 Stripe business failure closes the reserved tab and requires an explicit new top up', async ({
  page,
}) => {
  const credentials = await signInForTest(page);
  await controlStripe(page.request, credentials, {
    action: 'configure',
    settings: { payMode: 'business-failure' },
  });
  await enterFive(page);
  const opened = page.waitForEvent('popup');
  await cardPayment(page).click();
  const checkout = await opened;
  await expect.poll(() => checkout.isClosed()).toBe(true);
  await expect(
    page.getByRole('alert').filter({ hasText: 'The request could not be completed' }),
  ).toBeVisible();
  await page.reload();
  await expect(page.getByText('Result pending. Refresh later.', { exact: true })).toHaveCount(0);
  await expect(cardPayment(page)).toHaveCount(0);
  const snapshot = await controlStripe(page.request, credentials);
  expect(snapshot.metrics.payCount).toBe(1);
  expect(snapshot.orders).toEqual([]);
  await expect(page.getByRole('textbox', { name: 'Amount (USD)' })).toHaveValue('');
  expect((await controlStripe(page.request, credentials)).metrics.payCount).toBe(1);
  await controlStripe(page.request, credentials, {
    action: 'configure',
    settings: { payMode: 'normal' },
  });
  await page.getByRole('textbox', { name: 'Amount (USD)' }).fill('5');
  const nextPopup = page.waitForEvent('popup');
  await cardPayment(page).click();
  const nextCheckout = await nextPopup;
  await expect(nextCheckout).toHaveURL(
    /^https:\/\/checkout\.stripe\.com\/g\/pay\/cs_test_fixture_/,
  );
  expect((await controlStripe(page.request, credentials)).metrics.payCount).toBe(2);
  await nextCheckout.close();
});

test('an English custom amount can start Stripe checkout from the keyboard', async ({ page }) => {
  const credentials = await signInForTest(page);
  await page.goto('/console/billing');
  const amount = page.getByRole('textbox', { name: 'Amount (USD)' });
  await expect(amount).toHaveValue('');
  await expect(cardPayment(page)).toHaveCount(0);
  await amount.fill('5.00');
  const stripe = cardPayment(page);
  await expect(stripe).toBeEnabled();
  await expect
    .poll(async () => (await controlStripe(page.request, credentials)).metrics.quoteCount)
    .toBe(1);
  await stripe.focus();
  const opened = page.waitForEvent('popup');
  await stripe.press('Enter');
  const checkout = await opened;
  await expect(checkout).toHaveURL(/^https:\/\/checkout\.stripe\.com\/g\/pay\/cs_test_fixture_/);
  await checkout.close();
  await expect
    .poll(async () => (await controlStripe(page.request, credentials)).metrics.payCount)
    .toBe(1);
  expect((await controlStripe(page.request, credentials)).payBodies[0].amount).toBe(5);
});
