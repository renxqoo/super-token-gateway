import { expect, test } from './support/browser-fixture';
import { signInForTest } from './support/login-auth-test-user';
import { controlStripe } from './support/stripe-control';

test.beforeEach(async ({ context }) => {
  if (process.env.ONEASTER_E2E_MODE === 'development') test.setTimeout(60000);
  await context.route('https://checkout.stripe.com/g/pay/cs_test_fixture_*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<html><body>Isolated Stripe checkout</body></html>',
    }),
  );
});

test('USD 1 Stripe /g/pay/ checkout opens instead of reporting an unknown result and never replays on return', async ({
  page,
}) => {
  const credentials = await signInForTest(page, '/zh/console/billing');
  const balance = page.getByRole('group', { name: '账户余额', exact: true });
  await expect(balance).toContainText('123.45');
  await page.getByRole('textbox', { name: '充值金额（USD）' }).fill('1');
  const opened = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Stripe (Visa, Mastercard)', exact: true }).click();
  const checkout = await opened;
  await expect(checkout).toHaveURL(
    /^https:\/\/checkout\.stripe\.com\/g\/pay\/cs_test_fixture_\d+_1\?locale=en#fixture-fragment$/,
  );
  await expect(checkout.getByText('Isolated Stripe checkout', { exact: true })).toBeVisible();
  await expect(page.getByText('结果待确认，请稍后刷新。', { exact: true })).toHaveCount(0);
  await checkout.close();
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.reload();
  await expect(balance).toContainText('123.45');
  const result = await controlStripe(page.request, credentials);
  expect(result.metrics.payCount).toBe(1);
  expect(result.orders).toMatchObject([{ money: 1, status: 'pending' }]);
  expect(result.orders).toHaveLength(1);
  expect(result.payBodies).toMatchObject([{ amount: 1, payment_method: 'stripe' }]);
  expect(result.payBodies[0]).not.toHaveProperty('checkout_method');
  expect(result.payBodies[0]).not.toHaveProperty('expected_checkout_amount_minor');
  expect(result.creditedMicro).toBe('0');
});

test('a changed Stripe price from the Alipay entry requires approval of the created order before checkout', async ({
  page,
}) => {
  const credentials = await signInForTest(page, '/console/billing');
  await page.getByRole('textbox', { name: 'Amount (USD)' }).fill('5');
  const alipay = page.getByRole('button', { name: 'Stripe (Alipay)', exact: true });
  await expect(alipay).toHaveAccessibleDescription('Payment amount $5.00 Expected 500 credits');
  await controlStripe(page.request, credentials, {
    action: 'configure',
    settings: { quoteCents: 475 },
  });
  const reserved = page.waitForEvent('popup');
  await alipay.click();
  const initial = await reserved;
  const review = page.getByRole('dialog', { name: 'Confirm and go to payment' });
  await expect(review).toContainText('Principal $4.75 · Expected 500 credits');
  await expect.poll(() => initial.isClosed()).toBe(true);
  expect((await controlStripe(page.request, credentials)).orders).toMatchObject([
    { id: 1, money: 5, expected_pay_usd_cents: '475', status: 'pending' },
  ]);
  const confirmed = page.waitForEvent('popup');
  await review.getByRole('button', { name: 'Confirm and go to payment' }).click();
  const checkout = await confirmed;
  await expect(checkout).toHaveURL(
    /^https:\/\/checkout\.stripe\.com\/g\/pay\/cs_test_fixture_\d+_1\?locale=en#fixture-fragment$/,
  );
  await expect(checkout.getByText('Isolated Stripe checkout', { exact: true })).toBeVisible();
  await expect(review).toBeHidden();
  const result = await controlStripe(page.request, credentials);
  expect(result.metrics.payCount).toBe(1);
  expect(result.payBodies[0]).not.toHaveProperty('checkout_method');
  expect(result.orders).toHaveLength(1);
  await checkout.close();
  await page.getByRole('tab', { name: 'Payment history', exact: true }).click();
  const row = page.getByRole('row').filter({ hasText: result.orders[0].trade_no });
  await expect(row.getByRole('cell', { name: '$4.75', exact: true })).toBeVisible();
});

test('WeChat confirms 78.33 HKD for a 10 USD top-up before opening checkout', async ({ page }) => {
  const credentials = await signInForTest(page, '/zh/console/billing');
  const balance = page.getByRole('group', { name: '账户余额', exact: true });
  await page.getByRole('textbox', { name: '充值金额（USD）' }).fill('10');
  await page.getByRole('button', { name: 'Stripe (微信支付)', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '确认并前往支付' });
  await expect(dialog).toContainText(/HKD\s+78\.33/);
  await expect(dialog).toContainText(/10\.00.*1,000 积分/);
  expect((await controlStripe(page.request, credentials)).orders).toEqual([]);
  const opened = page.waitForEvent('popup');
  await dialog.getByRole('button', { name: '确认并前往支付' }).click();
  const checkout = await opened;
  await expect(checkout.getByText('Isolated Stripe checkout')).toBeVisible();
  const result = await controlStripe(page.request, credentials);
  expect(result.payBodies).toEqual([
    {
      amount: 10,
      payment_method: 'stripe',
      expected_checkout_amount_minor: '7833',
      success_url: 'https://api.oneaster.ai/billing/return/success',
      cancel_url: 'https://api.oneaster.ai/billing/return/cancel',
    },
  ]);
  expect(result.orders).toMatchObject([
    { money: 10, expected_pay_usd_cents: '1000', status: 'pending' },
  ]);
  expect(result.orders).toHaveLength(1);
  expect(result.creditedMicro).toBe('0');
  await expect(balance).toContainText('123.45');
  await checkout.close();
});

test('a WeChat creation conflict automatically refreshes the HKD amount with keyboard focus intact and waits for another confirmation', async ({
  page,
}) => {
  const credentials = await signInForTest(page, '/console/billing');
  await page.getByRole('button', { name: '$10', exact: true }).click();
  await page.getByRole('button', { name: 'Stripe (WeChat Pay)', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Confirm and go to payment' });
  await expect(dialog).toContainText(/HKD\s+78\.33/);
  await controlStripe(page.request, credentials, {
    action: 'configure',
    settings: { wechatRate: 78410 },
  });
  const pay = dialog.getByRole('button', { name: 'Confirm and go to payment' });
  const firstPopup = page.waitForEvent('popup');
  await pay.press('Enter');
  const rejected = await firstPopup;
  await expect.poll(() => rejected.isClosed()).toBe(true);
  await expect(dialog).toContainText(/HKD\s+78\.41/);
  await expect(dialog).not.toContainText(/HKD\s+78\.33/);
  await expect(dialog.getByRole('button', { name: 'Refresh', exact: true })).toHaveCount(0);
  await expect(pay).toBeFocused();
  const current = await controlStripe(page.request, credentials);
  expect(current.orders).toEqual([]);
  expect(current.metrics.payCount).toBe(1);
  expect(current.wechatQuoteCount).toBeGreaterThanOrEqual(2);
  const secondPopup = page.waitForEvent('popup');
  await page.keyboard.press('Enter');
  const checkout = await secondPopup;
  await expect(checkout.getByText('Isolated Stripe checkout')).toBeVisible();
  expect((await controlStripe(page.request, credentials)).orders).toHaveLength(1);
  await checkout.close();
});

test('a WeChat checkout failure after order creation closes the popup and checks payment history', async ({
  page,
}) => {
  const credentials = await signInForTest(page, '/console/billing');
  await controlStripe(page.request, credentials, {
    action: 'configure',
    settings: { payMode: 'checkout-failure' },
  });
  await page.getByRole('button', { name: '$10', exact: true }).click();
  await page.getByRole('button', { name: 'Stripe (WeChat Pay)', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Confirm and go to payment' });
  await expect(dialog).toContainText(/HKD\s+78\.33/);
  const before = await controlStripe(page.request, credentials);
  const opened = page.waitForEvent('popup');
  await dialog.getByRole('button', { name: 'Confirm and go to payment' }).click();
  const checkout = await opened;
  await expect.poll(() => checkout.isClosed()).toBe(true);
  await expect(page.getByText('Result pending. Refresh later.', { exact: true })).toBeVisible();
  await expect
    .poll(async () => (await controlStripe(page.request, credentials)).metrics.listCount)
    .toBeGreaterThan(before.metrics.listCount);
  const result = await controlStripe(page.request, credentials);
  expect(result.metrics.payCount).toBe(1);
  expect(result.orders).toHaveLength(1);
  expect(result.orders[0]).toMatchObject({ money: 10, status: 'pending' });
  await page.getByRole('tab', { name: 'Payment history', exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: result.orders[0].trade_no })).toBeVisible();
});

for (const wallet of ['Apple Pay', 'Google Pay']) {
  test(`${wallet} opens the default USD checkout`, async ({ page }) => {
    const credentials = await signInForTest(page, '/console/billing');
    await page.getByRole('textbox', { name: 'Amount (USD)' }).fill('20');
    const payment = page.getByRole('button', { name: wallet, exact: true });
    await expect(payment).toHaveAccessibleDescription(
      'Payment amount $20.00 Expected 2,000 credits',
    );
    const opened = page.waitForEvent('popup');
    await payment.click();
    const checkout = await opened;
    await expect(checkout.getByText('Isolated Stripe checkout')).toBeVisible();
    const result = await controlStripe(page.request, credentials);
    expect(result.payBodies).toEqual([
      {
        amount: 20,
        payment_method: 'stripe',
        success_url: 'https://api.oneaster.ai/billing/return/success',
        cancel_url: 'https://api.oneaster.ai/billing/return/cancel',
      },
    ]);
    await checkout.close();
  });
}

test('Stripe amount rejections disable WeChat and show feedback only below the amount input', async ({
  page,
}) => {
  const credentials = await signInForTest(page, '/zh/console/billing');
  const input = page.getByRole('textbox', { name: '充值金额（USD）' });
  await input.fill('0.01');
  const wechat = page.getByRole('button', { name: 'Stripe (微信支付)', exact: true });
  const title = page.getByRole('heading', { name: '付款方式', exact: true });
  const methods = title.locator('..');
  const amountFeedback = input.locator('..').getByRole('alert');
  const amountError = /请输入不低于\s*US\$1\.00\s*的金额/;
  await expect(amountFeedback).toHaveText(amountError);
  await expect(methods.getByRole('alert')).toHaveCount(0);
  await expect(page.getByText(amountError)).toHaveCount(1);
  await expect(input).toHaveAccessibleDescription(amountError);
  await expect(wechat).toBeDisabled();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(methods.getByRole('button', { name: '刷新', exact: true })).toHaveCount(0);
  await input.fill('1.22');
  const invalidAmount = '请检查金额后重试原请求。';
  await expect(amountFeedback).toHaveText(invalidAmount);
  await expect(methods.getByRole('alert')).toHaveCount(0);
  await expect(page.getByText(invalidAmount, { exact: true })).toHaveCount(1);
  await expect(input).toHaveValue('1.22');
  await expect(wechat).toBeDisabled();
  await expect(page.getByText(/步长|最多支持 2 位小数/)).toHaveCount(0);
  expect((await controlStripe(page.request, credentials)).metrics.payCount).toBe(0);
});
