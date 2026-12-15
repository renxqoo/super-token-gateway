import { expect, test } from './support/browser-fixture';
import { signInForTest } from './support/login-auth-test-user';
import { controlStripe } from './support/stripe-control';

test.beforeEach(() => {
  if (process.env.ONEASTER_E2E_MODE === 'development') test.setTimeout(60000);
});

for (const width of [1440, 390]) {
  test(`recharge places the payment methods beside or below the amount at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await signInForTest(page, '/console/billing');
    const amounts = page.getByRole('group', { name: 'Choose a payment amount' });
    const methods = page.getByRole('group', { name: 'Payment method' });
    await expect(amounts).toBeVisible();
    await expect(methods).toHaveCount(0);
    const cards = amounts.getByRole('button');
    await expect(cards).toHaveCount(6);
    await expect(cards.last()).toHaveAccessibleDescription('50,000 Credits');
    const columns = width === 1440 ? 3 : 2;
    const positions = await cards.evaluateAll((buttons) =>
      buttons.map((button) => {
        const { x, y, width: cardWidth, height } = button.getBoundingClientRect();
        return { x, y, width: cardWidth, height };
      }),
    );
    expect(positions).toHaveLength(6);
    const [firstRow] = positions;
    const endOfRow = positions[columns - 1];
    const secondRow = positions[columns];
    if (!firstRow || !endOfRow || !secondRow) throw new Error('Recharge cards are missing');
    expect(firstRow.height).toBeGreaterThan(0);
    expect(endOfRow.x).toBeGreaterThan(firstRow.x + firstRow.width);
    expect(endOfRow.y).toBeCloseTo(firstRow.y, 0);
    expect(secondRow.y).toBeGreaterThan(firstRow.y + firstRow.height);
    const initial = await amounts.boundingBox();
    await amounts.getByRole('button', { name: '$20', exact: true }).click();
    await expect(methods.getByRole('button', { name: 'Stripe (Visa, Mastercard)' })).toBeEnabled();
    const amount = await amounts.boundingBox();
    const method = await methods.boundingBox();
    const input = await page.getByRole('textbox', { name: 'Amount (USD)' }).boundingBox();
    if (!initial || !amount || !method || !input) throw new Error('Recharge controls are missing');
    expect(amount.x).toBeCloseTo(initial.x, 0);
    expect(amount.width).toBeCloseTo(initial.width, 0);
    if (width === 1440) {
      expect(amount.x + amount.width).toBeLessThan(method.x);
      expect(amount.width).toBeGreaterThan(method.width);
    } else {
      expect(input.y + input.height).toBeLessThan(method.y);
      expect(method.x + method.width).toBeLessThanOrEqual(width);
      const overflow = await page.evaluate(() => {
        const root = document.documentElement;
        return root.scrollWidth - root.clientWidth;
      });
      expect(overflow).toBeLessThanOrEqual(0);
    }
  });
}

test('the payment list shows all seven methods and restores focus after the network dialog closes', async ({
  page,
}) => {
  await signInForTest(page, '/console/billing');
  const names = [
    'Stripe (Visa, Mastercard)',
    'Stripe (WeChat Pay)',
    'Stripe (Alipay)',
    'Google Pay',
    'Apple Pay',
    /Stablecoin.*USDT.*USDC/,
    'PayPal',
  ];
  const methods = page.getByRole('group', { name: 'Payment method' }).getByRole('button');
  const preset = page.getByRole('button', { name: '$20', exact: true });
  await expect(preset).toBeEnabled();
  const heading = page.getByRole('heading', { name: 'Payment method', exact: true });
  await expect(heading).toHaveCount(0);
  await expect(methods).toHaveCount(0);
  await preset.click();
  await expect(heading).toBeVisible();
  await expect(methods).toHaveCount(names.length);
  for (const [index, name] of names.entries()) {
    const method = methods.nth(index);
    await expect(method).toHaveAccessibleName(name);
    await expect(method).toBeVisible();
    await expect(method).toBeEnabled();
    await expect(method.locator('img').first()).toBeVisible();
    await expect(method.locator('svg')).toBeVisible();
  }
  const networks = page.getByRole('button', { name: /USDT.*USDC/ });
  const dialog = page.getByRole('dialog', { name: 'Choose currency and network', exact: true });
  await expect(networks).toHaveAttribute('aria-haspopup', 'dialog');
  await expect(dialog).toBeHidden();
  await networks.focus();
  await networks.press('Enter');
  const solana = dialog.getByRole('button', { name: 'USDC · Solana', exact: true });
  await expect(solana).toBeEnabled();
  await solana.focus();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(networks).toBeFocused();
  await page.keyboard.press('Space');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(networks).toBeFocused();
});

test('the crypto network dialog shows the selected recharge amount and updates for a custom amount', async ({
  page,
}) => {
  await signInForTest(page, '/zh/console/billing');
  await page.getByRole('button', { name: '$20', exact: true }).click();
  const crypto = page.getByRole('button', { name: /USDT.*USDC/ });
  const dialog = page.getByRole('dialog', { name: '选择币种和网络' });
  await crypto.click();
  await expect(dialog.getByText('充值金额（USD）', { exact: true })).toBeVisible();
  await expect(dialog.getByText('US$20.00', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('textbox', { name: '充值金额（USD）' }).fill('37.45');
  await crypto.click();
  await expect(dialog.getByText('US$37.45', { exact: true })).toBeVisible();
  await expect(dialog.getByText('US$20.00', { exact: true })).toHaveCount(0);
});

test('invalid custom amounts block payment without erasing the draft', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 900 });
  const credentials = await signInForTest(page, '/console/billing');
  const stripe = page.getByRole('button', { name: 'Stripe (Visa, Mastercard)', exact: true });
  const stablecoins = page.getByRole('button', { name: /USDT.*USDC/ });
  const dialog = page.getByRole('dialog', { name: 'Choose currency and network', exact: true });
  const solana = dialog.getByRole('button', { name: 'USDC · Solana', exact: true });
  const amount = page.getByRole('textbox', { name: 'Amount (USD)' });
  await amount.fill('20.');
  await expect(stripe).toHaveCount(0);
  await expect(stablecoins).toHaveCount(0);
  await amount.blur();
  await expect(amount).toHaveAttribute('aria-invalid', 'true');
  await expect(amount).toHaveValue('20.');

  await amount.fill('14.99');
  await expect(stablecoins).toBeDisabled();
  await expect(solana).toHaveCount(0);
  await expect(stablecoins).toHaveAccessibleDescription(/Enter an amount of at least \$15\.00/);
  await amount.fill('15.00');
  await expect(stripe).toBeEnabled();
  await expect(stablecoins).toHaveAccessibleDescription(/\$15\.00/);
  await stablecoins.click();
  await expect(solana).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await amount.fill('15.01');
  await amount.blur();
  await expect(stripe).toBeDisabled();
  await expect(stablecoins).toBeEnabled();
  await expect(amount).toHaveValue('15.01');

  await amount.fill('20.00');
  await expect(stripe).toBeEnabled();
  await amount.press('End');
  await amount.press('5');
  await expect(amount).toHaveValue('20.00');
  await expect(amount.locator('..').getByRole('alert')).toHaveCount(0);
  expect((await controlStripe(page.request, credentials)).metrics.payCount).toBe(0);
});

test('real language navigation preserves the custom payment draft and never reinterprets invalid separators', async ({
  page,
}) => {
  const credentials = await signInForTest(page, '/console/billing');
  await page.getByRole('textbox').fill('21.00');
  await page.getByRole('banner').getByRole('combobox').selectOption('de');
  await expect(page).toHaveURL(/\/de\/console\/billing$/);
  await expect(page.getByRole('textbox')).toHaveValue('21,00');
  const card = page.getByRole('button', { name: 'Stripe (Visa, Mastercard)', exact: true });
  await expect(card).toBeEnabled();
  await page.getByRole('textbox').fill('12.34');
  await page.getByRole('banner').getByRole('combobox').selectOption('en');
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/console\/billing$/);
  await expect(page.getByRole('textbox')).toHaveValue('12.34');
  await expect(card).toHaveCount(0);
  await expect(page.getByRole('button', { name: /USDT.*USDC/ })).toHaveCount(0);
  expect((await controlStripe(page.request, credentials)).metrics.payCount).toBe(0);
});

const locale = 'de';
const value = '20,00';

test('a decimal-comma amount creates the exact Stripe purchase', async ({ page, context }) => {
  const credentials = await signInForTest(page, `/${locale}/console/billing`);
  await context.route('https://checkout.stripe.com/g/pay/cs_test_fixture_*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<html><body>Isolated Stripe checkout</body></html>',
    }),
  );
  const input = page.getByRole('textbox');
  await input.fill(value);
  const googlePay = page.getByRole('button', { name: 'Google Pay', exact: true });
  await expect(googlePay).toBeEnabled();
  await expect(googlePay).toHaveAccessibleDescription(/20,00/);
  expect((await controlStripe(page.request, credentials)).metrics).toMatchObject({
    quoteCount: 1,
    payCount: 0,
  });
  const popup = page.waitForEvent('popup');
  await googlePay.click();
  const checkout = await popup;
  await expect(checkout).toHaveURL(/^https:\/\/checkout\.stripe\.com\/g\/pay\/cs_test_fixture_/);
  const result = await controlStripe(page.request, credentials);
  expect(result.metrics.payCount).toBe(1);
  expect(result.payBodies[0].amount).toBe(20);
  await expect(input).toHaveValue(value);
  await checkout.close();
});
