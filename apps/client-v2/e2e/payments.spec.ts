import type { Page, Route } from '@playwright/test';
import { expect, test } from './support/browser-fixture';
import { controlStripe } from './support/stripe-control';
import { signInForTest, loginAuthTestUser } from './support/login-auth-test-user';

test.beforeEach(() => {
  if (process.env.ONEASTER_E2E_MODE === 'development') test.setTimeout(60000);
});

test('the top up tab opens at the amount picker and the history tab shows payment orders', async ({
  page,
}) => {
  await signInForTest(page, '/zh/console/billing');
  await expect(page.getByRole('group', { name: '账户余额', exact: true })).toBeVisible();
  const topupTab = page.getByRole('tab', { name: '在线充值', exact: true });
  const historyTab = page.getByRole('tab', { name: '充值记录', exact: true });
  const topup = page.getByRole('tabpanel', { name: '在线充值', exact: true });
  const presets = topup.getByRole('group', { name: '选择支付金额', exact: true });
  await expect(presets).toBeVisible();
  await expect(topup.getByRole('heading', { name: '在线充值', exact: true })).toHaveCount(0);
  await expect(
    topup.getByText('通过托管付款页为 OneAster 账户充值。', { exact: true }),
  ).toHaveCount(0);
  await expect(topup.getByRole('button', { name: '充值订单', exact: true })).toHaveCount(0);
  await expect(topup.getByRole('link', { name: '充值订单', exact: true })).toHaveCount(0);
  await historyTab.click();
  await expect(page.getByRole('heading', { name: '充值订单', exact: true })).toBeVisible();
  await topupTab.click();
  await expect(presets).toBeVisible();
});

async function captureOrderCreation(page: Page) {
  const result = Promise.withResolvers<string>();
  const pattern = '**/console/billing';
  async function capture(route: Route) {
    if (route.request().method() !== 'POST') {
      await route.continue();
      return;
    }
    try {
      const response = await route.fetch();
      const body = await response.body();
      await route.fulfill({ response, body });
      const id = /"order":\s*\{\s*"id":"([a-f\d-]{36})"/.exec(body.toString('utf8'))?.[1];
      if (id) {
        result.resolve(id);
        await page.unroute(pattern, capture);
      }
    } catch (error) {
      result.reject(error);
      await route.abort();
      await page.unroute(pattern, capture);
    }
  }
  await page.route(pattern, capture);
  return { result: result.promise };
}

async function createOrder(page: Page) {
  await page.context().route('https://nowpayments.io/payment/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<html><body>Isolated hosted checkout</body></html>',
    }),
  );
  await page.goto('/console/billing');
  const input = page.getByRole('textbox', { name: 'Amount (USD)' });
  await expect(input).toHaveValue('');
  await expect(page.getByRole('group', { name: 'Payment method' })).toHaveCount(0);
  await input.fill('25.01');
  const methods = page.getByRole('button', { name: /Stablecoin/ });
  await methods.click();
  const networks = page.getByRole('dialog', { name: 'Choose currency and network', exact: true });
  await expect(networks).toContainText('$25.01');
  for (const asset of ['USDT', 'USDC']) {
    const coin = networks.getByRole('group', { name: asset, exact: true });
    await expect(coin.getByRole('button')).toHaveCount(4);
  }
  const popupPromise = page.waitForEvent('popup');
  const created = await captureOrderCreation(page);
  await networks.getByRole('button', { name: 'USDC · Solana', exact: true }).click();
  const [checkout, id] = await Promise.all([popupPromise, created.result]);
  await expect(checkout).toHaveURL(/^https:\/\/nowpayments\.io\/payment\//);
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/console\/billing$/);
  expect(await checkout.evaluate(() => window.opener)).toBeNull();
  await expect(input).toHaveValue('25.01');
  await expect(methods).toHaveAttribute('aria-expanded', 'false');
  await expect(networks).toBeHidden();
  await checkout.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await checkout.close();
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(
    page.getByRole('status', { name: 'Have you completed your payment?' }),
  ).toBeVisible();
  const dialog = page.getByRole('status', { name: 'Have you completed your payment?' });
  await expect(
    dialog.getByRole('link', { name: 'View order status', exact: true }),
  ).toHaveAttribute('href', '/console/billing?tab=orders');
  await dialog.getByRole('link', { name: 'View order status', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Payment history' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('heading', { name: 'Payment orders', exact: true })).toBeVisible();
  await page.goto(`/console/recharges/${id}`);
  return id;
}

test('NOWPayments preserves exact creation and detail returns while history uses only native topups', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const credentials = await signInForTest(page);
  const id = await createOrder(page);
  await expect(page.getByRole('status')).toContainText('Awaiting credit');
  await expect(page.getByRole('link', { name: 'Go to payment' })).toHaveAttribute(
    'href',
    /^https:\/\/nowpayments\.io\/payment\/\?iid=\d+$/,
  );
  await expect(page.getByText('0.00', { exact: true })).toBeVisible();
  await expect(page.getByText('USDC · Solana', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('status')).toContainText('Awaiting credit');
  await page.goto(`/?order_id=${id}&success=true`);
  await expect(page).toHaveURL(new RegExp(`^https?://[^/]+/console/recharges/${id}\\?returned=1$`));
  await expect(page.getByText('Credited', { exact: true })).toHaveCount(0);
  await expect(
    page.getByRole('status', { name: 'Have you completed your payment?' }),
  ).toBeVisible();
  await page
    .getByRole('status', { name: 'Have you completed your payment?' })
    .getByRole('link', { name: 'View order status', exact: true })
    .click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/console\/billing\?tab=orders$/);
  await expect(page.getByRole('tab')).toHaveCount(4);
  await expect(page.getByRole('combobox', { name: 'Order state' })).toHaveCount(0);
  await expect(page.getByRole('cell', { name: 'No orders.', exact: true })).toBeVisible();
  const reads = (await controlStripe(page.request, credentials)).metrics.listCount;
  await page.getByRole('button', { name: 'Refresh order', exact: true }).click();
  await expect
    .poll(async () => (await controlStripe(page.request, credentials)).metrics.listCount)
    .toBe(reads + 1);
  await expect(page.getByRole('cell', { name: 'No orders.', exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('unified-orders.png'), fullPage: true });
  await page.goto('/zh/console/billing?tab=orders');
  await expect(page.getByRole('heading', { name: '充值订单', exact: true })).toBeVisible();
  await expect(page.getByRole('tab')).toHaveCount(4);
  await expect(page.getByRole('main')).not.toContainText('payments.');
  expect(errors).toEqual([]);
});

test('an anonymous payment return preserves the order through sign-in and denies other accounts', async ({
  page,
}) => {
  const credentials = await signInForTest(page);
  const id = await createOrder(page);
  await page.context().clearCookies();
  await page.goto(`/?order_id=${id}`);
  await expect(page).toHaveURL(new RegExp('^https?://[^/]+/login\\?next='));
  expect(new URL(page.url()).searchParams.get('next')).toBe(`/console/recharges/${id}?returned=1`);
  await page.locator('input[name="username"]').fill(credentials.username);
  await page.locator('input[name="password"]').fill(credentials.password);
  await page.locator('form button[type="submit"]').click();
  await expect(page).toHaveURL(new RegExp(`^https?://[^/]+/console/recharges/${id}\\?returned=1$`));
  await expect(
    page.getByRole('status', { name: 'Have you completed your payment?' }),
  ).toBeVisible();
  await page.context().clearCookies();
  await signInForTest(page);
  await page.goto(`/console/recharges/${id}`);
  await expect(page.locator('[data-slot="toast"][data-type="error"]')).toBeVisible();
  await expect(page.getByRole('main').getByText(id, { exact: true })).toHaveCount(0);
  await page.context().clearCookies();
  await loginAuthTestUser(page, credentials, `/console/recharges/${id}`);
  await expect(page.getByRole('status')).toContainText('Awaiting credit');
});

test('returning from another browser tab preserves the exact payment amount', async ({
  page,
  context,
}) => {
  await signInForTest(page);
  await page.goto('/console/billing');
  const amount = page.getByLabel('Amount (USD)');
  await amount.fill('15.01');
  const other = await context.newPage();
  await other.goto('about:blank');
  await other.bringToFront();
  await page.bringToFront();
  await expect(amount).toHaveValue('15.01');
  await other.close();
});

test('not paid closes the prompt and the next payment creates a new order', async ({
  page,
  context,
}) => {
  await signInForTest(page);
  await context.route('https://nowpayments.io/payment/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: 'Checkout' }),
  );
  await page.goto('/console/billing');
  await page.getByRole('button', { name: '$25', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Choose currency and network', exact: true });
  const stablecoin = picker.getByRole('button', { name: 'USDT · TRON (TRC20)', exact: true });
  const networks = page.getByRole('button', { name: /Stablecoin/ });
  await networks.click();
  const firstPopup = page.waitForEvent('popup');
  await stablecoin.click();
  const first = await firstPopup;
  await expect(first).toHaveURL(/^https:\/\/nowpayments\.io\/payment\//);
  const firstUrl = first.url();
  await first.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await first.close();
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const returned = page.getByRole('status', { name: 'Have you completed your payment?' });
  await returned.getByRole('button', { name: 'Not paid' }).click();
  await expect(returned).toHaveCount(0);
  await page.getByRole('button', { name: '$50', exact: true }).click();
  await networks.click();
  const secondPopup = page.waitForEvent('popup');
  await stablecoin.click();
  const second = await secondPopup;
  await expect(second).toHaveURL(/^https:\/\/nowpayments\.io\/payment\//);
  expect(second.url()).not.toBe(firstUrl);
  await second.close();
  await page.goto('/console/billing?tab=orders');
  await expect(page.getByRole('heading', { name: 'Payment orders', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'No orders.', exact: true })).toBeVisible();
});
