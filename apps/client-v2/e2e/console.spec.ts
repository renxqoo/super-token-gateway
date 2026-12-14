import { selectKeyModels } from './support/key-model-picker';
import { signInForTest } from './support/login-auth-test-user';
import { readFile } from 'node:fs/promises';
import { expect, test } from './support/browser-fixture';

test.beforeEach(async ({ page }) => {
  await signInForTest(page);
});

const workspace = 'Workspace navigation';

test('console is a separate routed workspace with working navigation', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await page.goto('/console');
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/console$/);
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('contentinfo')).toHaveCount(0);
  await expect(
    page.locator('#console-sidebar').getByRole('link', { name: 'OneAster home' }),
  ).toBeVisible();
  await expect(
    page.getByRole('banner').getByRole('button', { name: 'Personal account' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(page.locator('#console-sidebar')).toHaveAttribute('data-collapsed', 'true');
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await expect(page.locator('#console-sidebar')).toHaveAttribute('data-collapsed', 'false');
  await page.getByRole('button', { name: '30D' }).click();
  await expect(page.locator('dl dd').first()).toHaveText('121');
  await expect(
    page.getByRole('img', { name: 'Aggregated token activity', exact: true }),
  ).toBeVisible();
  await expect(page.locator('.recharts-area-dots circle')).not.toHaveCount(0);
  expect(errors).toEqual([]);
});

test('keys validate names and persist an asynchronous one-time secret with a precise Credits budget', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/console/keys');
  await page.getByRole('button', { name: 'Create API key' }).click();
  const form = page.getByRole('dialog', { name: 'Create an API key' });
  await form.getByRole('button', { name: 'Create API key' }).click();
  await expect(form.getByLabel('Key name')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('dialog', { name: 'Your new key is ready' })).toHaveCount(0);
  await form.getByLabel('Key name').fill('Browser project');
  await form.getByLabel('Total budget (CREDITS)').fill('25.5001');
  await expect(form.getByRole('button', { name: 'Create API key' })).toBeEnabled();
  await selectKeyModels(page, ['test/fast', 'test/precise']);
  const { promise: createGate, resolve: releaseCreate } = Promise.withResolvers<void>();
  let createRequests = 0;
  await page.route('**/console/keys', async (route) => {
    if (
      route.request().method() === 'POST' &&
      route.request().postData()?.includes('Browser project')
    ) {
      createRequests++;
      await createGate;
    }
    await route.continue();
  });
  await form.getByRole('button', { name: 'Create API key' }).click();
  await expect(form.getByRole('button', { name: 'Creating…' })).toBeDisabled();
  await expect(form.getByLabel('Key name')).toBeDisabled();
  releaseCreate();
  const secret = page.getByRole('dialog', { name: 'Your new key is ready' });
  await expect(secret).toBeVisible();
  expect(createRequests).toBe(1);
  await page.unroute('**/console/keys');
  const value = await secret.locator('code').innerText();
  expect(value).toMatch(/^sk-[A-Za-z0-9_-]{43}$/);
  await expect(secret).not.toContainText('sample credential');
  await secret.getByRole('button', { name: 'Copy key' }).click();
  await expect(page.locator('[data-slot="toast"]').filter({ hasText: 'Key copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(value);
  await secret.getByRole('button', { name: "I've saved my key" }).click();
  await page
    .getByRole('navigation', { name: workspace, exact: true })
    .getByRole('link', { name: 'Overview', exact: true })
    .click();
  await expect(page).toHaveURL('/console?workspace=personal');
  await page
    .getByRole('navigation', { name: workspace, exact: true })
    .getByRole('link', { name: 'API keys', exact: true })
    .click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/console\/keys$/);
  await page.reload();
  await page.getByRole('searchbox').fill('Browser project');
  await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
  const row = page
    .getByRole('row')
    .filter({ has: page.getByRole('cell').getByText('Browser project', { exact: true }) });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('test/fast');
  await row.getByRole('button', { name: 'test/fast +1 more', exact: true }).click();
  const models = page.getByRole('dialog', { name: 'Models (2)', exact: true });
  await expect(models.getByText('test/fast', { exact: true })).toBeVisible();
  await expect(models.getByText('test/precise', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(models).toBeHidden();
  await expect(row).toContainText('25.5001 Credits');
  await expect(row).not.toContainText(value.slice(0, 12));
  await expect(page.getByText(value, { exact: true })).toHaveCount(0);
  await row.getByRole('button', { name: 'Revoke Browser project' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(row.getByRole('button', { name: 'Revoke Browser project' })).toBeEnabled();
  await row.getByRole('button', { name: 'Revoke Browser project' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Revoke key', exact: true }).click();
  await expect(row).toHaveCount(0);
  await expect(
    page.locator('[data-slot="toast"]').filter({ hasText: 'API key revoked' }),
  ).toBeVisible();
  await page.reload();
  await expect(row).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Revoke Browser project' })).toHaveCount(0);
});

test('wallet shows exact four-decimal balances alongside hosted payments without dead ledger links', async ({
  page,
}) => {
  await page.goto('/console/billing');
  await expect(page.getByRole('heading', { name: 'Wallet', exact: true })).toBeVisible();
  await expect(page.getByText('Balance', { exact: true }).locator('..')).toContainText(
    '123.4567 Credits',
  );
  await expect(page.getByText('Reserved credits', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Available credits', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'View account ledger', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '$25', exact: true }).click();
  await page.getByRole('tab', { name: 'Payment history' }).click();
  await expect(page).toHaveURL('/console/billing?tab=orders');
  await page.getByRole('tab', { name: 'Add credits' }).click();
  await expect(page.getByRole('textbox', { name: 'Amount (USD)' })).toHaveValue('25.00');
  await page.getByRole('button', { name: /Stablecoin/ }).click();
  const networks = page.getByRole('dialog', { name: 'Choose currency and network', exact: true });
  await expect(networks.getByRole('button', { name: 'USDT · TRON (TRC20)' })).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(networks).toBeHidden();
  await expect(page.getByRole('button', { name: '$10', exact: true })).toBeVisible();
  await expect(
    page.getByRole('button', { name: /Review top up|Add demo credits|Download receipt/ }),
  ).toHaveCount(0);
  await page.goto('/console/billing/ledger');
  await expect(
    page.locator('[data-slot="toast"]').filter({ hasText: 'This action is currently' }),
  ).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Next page', exact: true })).toHaveCount(0);
  await page
    .locator('[data-slot="toast"]')
    .filter({ hasText: 'This action is currently' })
    .getByRole('button', { name: 'Try again', exact: true })
    .click();
  await expect(
    page.locator('[data-slot="toast"]').filter({ hasText: 'This action is currently' }),
  ).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
  await page
    .getByRole('navigation', { name: workspace, exact: true })
    .getByRole('link', { name: 'Billing', exact: true })
    .click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/console\/billing$/);
  await page.reload();
  await expect(page.getByText('Available credits', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Balance', { exact: true }).locator('..')).toContainText(
    '123.4567 Credits',
  );
});

test('CSV export reconciliation dialog exports all matching requests across pages with exact four-decimal display', async ({
  page,
}) => {
  await page.goto('/console/usage');
  const table = page.getByRole('table', { name: 'Consumption records', exact: true });
  await expect(page.locator('dl').locator('dd').first()).toHaveText('121');
  await expect(page.getByText('Showing 1–20 of 121', { exact: true })).toBeVisible();
  await expect(table.locator('tbody tr')).toHaveCount(20);
  const reported = table.locator('tbody tr').first().getByRole('cell');
  await expect(reported).toHaveCount(9);
  await expect(reported.nth(2)).toHaveText('100');
  await expect(reported.nth(3)).toHaveText('20');
  await expect(reported.nth(4)).toHaveText('120');
  await expect(reported.nth(5)).toHaveText('0.0001 Credits');
  await expect(reported.nth(6)).toHaveText('1000 ms');
  await expect(reported.nth(7)).toContainText('test-request-1');
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(page.getByText('Showing 21–40 of 121', { exact: true })).toBeVisible();
  await expect(page.locator('dl').locator('dd').first()).toHaveText('121');
  await expect(table.locator('tbody tr').first()).toContainText('21');
  await expect(table.getByRole('row')).toHaveCount(21);
  const range = await page
    .getByRole('tabpanel', { name: 'Token usage records' })
    .locator('p time')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('datetime')));
  expect(range).toHaveLength(2);
  await page.getByRole('button', { name: 'Export CSV' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export reconciliation data', exact: true });
  await expect(dialog).toBeVisible();
  const downloadPromise = page.waitForEvent('download');
  const responsePromise = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/console/requests/export',
  );
  await dialog.getByRole('button', { name: 'Download CSV', exact: true }).click();
  const response = await responsePromise;
  expect(response.status()).toBe(200);
  expect(response.headers()['x-oneaster-export-rows']).toBe('121');
  expect(new URL(response.url()).searchParams.get('from')).toBe(range[0]);
  expect(new URL(response.url()).searchParams.get('to')).toBe(range[1]);
  for (const field of ['start_timestamp', 'end_timestamp', 'type', 'model_name', 'page', 'size'])
    expect(new URL(response.url()).searchParams.has(field)).toBe(false);
  const download = await downloadPromise;
  const path = await download.path();
  if (!path) throw new Error('CSV download is missing');
  const csv = await readFile(path, 'utf8');
  expect(csv.trim().split('\n')).toHaveLength(122);
  expect(csv).toContain('121,test-request-121,');
  expect(csv).toContain(',test/fast,default,2,1,0.0001,0.00,100,20,true,1');
});

test('native model filtering and CSV use the same range without exposing unsupported state filters', async ({
  page,
}) => {
  await page.goto('/console/usage');
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(page.getByText('Showing 21–40 of 121', { exact: true })).toBeVisible();
  await page.getByLabel('Model', { exact: true }).fill('test/fast');
  await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
  await expect(page.getByText('Showing 1–20 of 60', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Previous page', exact: true })).toBeDisabled();
  const table = page.getByRole('table', { name: 'Consumption records', exact: true });
  await expect(table.getByRole('cell', { name: 'test/fast', exact: true })).toHaveCount(20);
  await page.getByRole('button', { name: 'Export CSV' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export reconciliation data', exact: true });
  const downloadPromise = page.waitForEvent('download');
  const responsePromise = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/console/requests/export',
  );
  await dialog.getByRole('button', { name: 'Download CSV', exact: true }).click();
  const response = await responsePromise;
  expect(response.status()).toBe(200);
  const parameters = new URL(response.url()).searchParams;
  expect(parameters.get('model')).toBe('test/fast');
  for (const field of ['start_timestamp', 'end_timestamp', 'type', 'model_name', 'page', 'size'])
    expect(parameters.has(field)).toBe(false);
  expect(parameters.has('state')).toBe(false);
  expect(parameters.has('billing_state')).toBe(false);
  expect(response.headers()['x-oneaster-export-rows']).toBe('60');
  await expect(dialog).toBeHidden();
  const range = await page
    .getByRole('tabpanel', { name: 'Token usage records' })
    .locator('p time')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('datetime')));
  expect(range).toHaveLength(2);
  expect(parameters.get('from')).toBe(range[0]);
  expect(parameters.get('to')).toBe(range[1]);
  const path = await (await downloadPromise).path();
  if (!path) throw new Error('CSV download is missing');
  const rows = (await readFile(path, 'utf8')).trimEnd().split('\n');
  expect(rows).toHaveLength(61);
  expect(rows[0]).toBe(
    '\ufeffnative_log_id,request_id,created_at_utc,model_id,group,log_type,quota,credits,credits_display,prompt_tokens,completion_tokens,is_stream,duration_seconds',
  );
  for (const row of rows.slice(1))
    expect(row.split(',').slice(3)).toEqual([
      'test/fast',
      'default',
      '2',
      '1',
      '0.0001',
      '0.00',
      '100',
      '20',
      'true',
      '1',
    ]);
  await expect(page.getByRole('combobox', { name: 'Execution state' })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Billing state' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Export CSV' })).toBeEnabled();
});

test('the mobile billing entry opens the authenticated account billing route', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/console/keys');
  await expect(page.getByRole('searchbox', { name: 'Search keys by name' })).toBeEnabled();
  await page.getByRole('button', { name: 'Open workspace menu' }).click();
  await page
    .getByRole('dialog', { name: 'Mobile workspace navigation' })
    .getByRole('link', { name: 'Billing', exact: true })
    .click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/console\/billing$/);
});

test.describe('local timestamp presentation', () => {
  const timeZone = 'America/New_York';
  test.use({ timezoneId: timeZone });
  test('refresh preserves exact request instants and uses the browser time zone across midnight', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const fixedTime = new Date('2026-10-23T00:30:00.000Z');
    await page.goto('/console/usage');
    await page.clock.setFixedTime(fixedTime);
    const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
    await refresh.click();
    const rangeTimes = page
      .getByRole('tabpanel', { name: 'Token usage records' })
      .locator('p time');
    await expect(rangeTimes.last()).toHaveAttribute('datetime', fixedTime.toISOString());
    await expect(page.getByText('10/22/2026 20:00', { exact: true })).toBeVisible();

    const firstRequest = page.locator('main tbody tr').first().locator('td time');
    await expect(firstRequest).toHaveAttribute('datetime', '2026-10-23T00:28:59.000Z');
    await expect(firstRequest).toHaveText('10/22/2026 20:28:59');
    await expect(firstRequest).toHaveAttribute('title', /GMT-04:00/);
    await expect(rangeTimes).toHaveText(['10/15/2026 20:30', '10/22/2026 20:30']);
    expect(errors).toEqual([]);
  });
});

test('wide screens keep the heading next to the sidebar and release space after collapse', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/console?workspace=personal');
  const title = page.getByRole('heading', { name: 'Dashboard', exact: true });
  await expect(title).toBeVisible();
  const bounds = async () =>
    title.evaluate((el) => {
      const sidebar = document.querySelector('#console-sidebar')?.getBoundingClientRect();
      const main = el.closest('main');
      if (!sidebar || !main) throw new Error('Missing console layout');
      return { gap: el.getBoundingClientRect().left - sidebar.right, width: main.clientWidth };
    });
  const before = await bounds();
  expect(before.gap).toBeGreaterThanOrEqual(16);
  expect(before.gap).toBeLessThanOrEqual(32);
  await page.locator('header button[aria-controls=console-sidebar]').click();
  await expect.poll(async () => (await bounds()).width).toBeGreaterThan(before.width + 140);
  await expect.poll(async () => (await bounds()).gap).toBe(before.gap);
});

test('search follows the focused category, honors composition and finds keys in Chinese', async ({
  page,
}) => {
  await page.goto('/zh/console/keys');
  await page.getByRole('button', { name: /搜索模型/ }).click();
  const dialog = page.getByRole('dialog');
  const docs = dialog.getByRole('button', { name: /文档.*API/ });
  await docs.focus();
  await page.keyboard.press('Enter');
  await expect(docs).toHaveAttribute('aria-pressed', 'true');
  const input = dialog.getByRole('searchbox');
  await input.fill('密钥');
  await input.press('Home');
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: /API 密钥/ })).toBeVisible();
  await expect(dialog.getByText('api.oneaster.ai/v1')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: /搜索模型/ })).toBeFocused();
});

test('invoice continues to a prefilled ticket without tax data in the URL', async ({ page }) => {
  await page.goto('/console/billing?tab=invoices');
  const panel = page.getByRole('tabpanel', { name: 'Invoices' });
  await panel.getByRole('textbox', { name: /Company name/ }).fill('Example studio');
  await panel.getByRole('textbox', { name: /Order ID/ }).fill('ABC-123');
  await panel.getByRole('textbox', { name: /Tax ID/ }).fill('local-tax-example');
  await panel.getByRole('link', { name: /Open a billing ticket/ }).click();
  await expect(page).toHaveURL('/console/support/new');
  await expect(page.getByLabel('Description', { exact: true })).toHaveValue(
    /Example studio[\s\S]*ABC-123[\s\S]*local-tax-example/,
  );
  await expect(page.getByLabel('Subject', { exact: true })).not.toHaveValue('');
});

test('all seven methods sit beside the amounts on desktop and below them on a phone', async ({
  page,
}) => {
  await page.goto('/console/billing');
  const amounts = page.getByRole('group', { name: 'Choose a payment amount' });
  const methods = page.getByRole('group', { name: 'Payment method' });
  const rows = methods.getByRole('button');
  const input = page.getByRole('textbox', { name: 'Amount (USD)' });
  await expect(input).toHaveValue('');
  await expect(amounts.getByRole('button', { pressed: false })).toHaveCount(6);
  await expect(methods).toHaveCount(0);
  await amounts.getByRole('button', { name: '$20', exact: true }).click();
  await expect(rows).toHaveCount(7);
  for (const name of [
    /Visa.*Mastercard/,
    /WeChat Pay/,
    /Alipay/,
    'Google Pay',
    'Apple Pay',
    /Stablecoin/,
    'PayPal',
  ]) {
    await expect(methods.getByRole('button', { name })).toBeVisible();
  }
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 960 });
    const left = await amounts.boundingBox();
    const right = await methods.boundingBox();
    if (!left || !right) throw new Error('Missing payment columns');
    expect(left.x + left.width).toBeLessThan(right.x);
    expect(await methods.evaluate((group) => group.scrollWidth <= group.clientWidth)).toBe(true);
  }
  const boxes = await rows.evaluateAll((buttons) =>
    buttons.map((button) => button.getBoundingClientRect().toJSON()),
  );
  for (const [index, box] of boxes.entries()) {
    if (index) expect(box.top).toBeGreaterThanOrEqual(boxes[index - 1].bottom);
  }
  const crypto = methods.getByRole('button', { name: /Stablecoin/ });
  await amounts.getByRole('button', { name: '$10', exact: true }).click();
  await expect(crypto).toBeDisabled();
  await expect(crypto).toContainText('$15.00');
  await expect(methods.getByRole('button', { name: /Visa/ })).toBeEnabled();
  await amounts.getByRole('button', { name: '$50', exact: true }).click();
  await expect(crypto).toBeEnabled();
  await crypto.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Choose currency and network' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(crypto).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  const top = await amounts.boundingBox();
  const bottom = await methods.boundingBox();
  if (!top || !bottom) throw new Error('Missing payment sections on mobile');
  expect(top.y + top.height).toBeLessThan(bottom.y);
  await expect(rows).toHaveCount(7);
  await rows.last().scrollIntoViewIfNeeded();
  await expect(rows.last()).toBeInViewport();
  await input.clear();
  await expect(methods).toHaveCount(0);
  await expect(amounts.getByRole('button', { pressed: false })).toHaveCount(6);
  await input.fill('37.45');
  await expect(rows).toHaveCount(7);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
