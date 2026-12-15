import { selectKeyModels } from './support/key-model-picker';
import type { Page, Request } from '@playwright/test';
import { test, expect } from './support/auth-fixture';

test.use({ timezoneId: 'Asia/Shanghai' });

async function createKeyInBrowser(
  page: Page,
  { name, model, expires }: { name: string; model: string; expires?: string },
) {
  await page.getByRole('button', { name: 'Create API key', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Create an API key', exact: true });
  await form.getByLabel('Key name', { exact: true }).fill(name);
  await selectKeyModels(page, [model]);
  await form.getByLabel('Total budget (CREDITS)', { exact: true }).fill('1.0001');
  if (expires) {
    await form.getByRole('button', { name: 'Custom', exact: true }).click();
    await form.getByLabel('Expires at (optional)', { exact: true }).fill(expires);
  }
  const requests: Request[] = [];
  function capture(request: Request) {
    if (
      request.method() === 'POST' &&
      new URL(request.url()).pathname === '/console/keys' &&
      request.postData()?.includes(name)
    )
      requests.push(request);
  }
  page.on('request', capture);
  try {
    await form.getByRole('button', { name: 'Create API key', exact: true }).click();
    const secret = page.getByRole('dialog', { name: 'Your new key is ready', exact: true });
    await expect(secret).toBeVisible();
    expect(
      /^sk-[A-Za-z0-9_-]{43}$/.test(await secret.locator('code').innerText()),
      'The creation must return a valid one-time credential',
    ).toBe(true);
    await secret.getByRole('button', { name: "I've saved my key", exact: true }).click();
    await expect(page.getByRole('table').getByText(name, { exact: true })).toBeVisible();
    expect(requests.length).toBe(1);
    const [request] = requests;
    if (!request) throw new Error('The successful creation request is missing');
    return request;
  } finally {
    page.off('request', capture);
  }
}

async function prepareKeysWithCapturedAction(page: Page, request: Request) {
  const body = request.postData();
  const originalName = 'Controls key 01';
  const originalModel = 'test/fast';
  if (body?.split(originalName).length !== 2 || body.split(originalModel).length !== 2)
    throw new Error('The captured creation must contain unique seed values');
  const headers = Object.fromEntries(
    Object.entries(await request.allHeaders()).filter(([key]) =>
      [
        'accept',
        'content-type',
        'next-action',
        'next-router-state-tree',
        'origin',
        'referer',
      ].includes(key),
    ),
  );
  if (!headers['next-action']) throw new Error('The successful creation Action is missing');
  return async (name: string, model: string) => {
    const response = await page.request.post(request.url(), {
      headers,
      data: body.replace(originalName, name).replace(originalModel, model),
    });
    try {
      expect(response.status(), 'The seed Action must complete over HTTP').toBe(200);
      const result = await response.text();
      expect(
        result.includes('"ok":true') && /sk-[A-Za-z0-9_-]{43}/.test(result),
        'The seed Action must create a key rather than return a business error',
      ).toBe(true);
    } finally {
      await response.dispose();
    }
  };
}

test('native key search resets pagination and Refresh retrieves new data without applying draft filters', async ({
  page,
  auth,
}) => {
  await auth.login('/console/keys');
  await expect(page.getByRole('heading', { name: 'API keys', exact: true })).toHaveCount(1);
  await expect(page.getByText('Manage access to your workspace.', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Next page', exact: true })).toHaveCount(0);
  const request = await createKeyInBrowser(page, { name: 'Controls key 01', model: 'test/fast' });
  const prepare = await prepareKeysWithCapturedAction(page, request);
  for (let number = 2; number <= 21; number++)
    await prepare(
      `Controls key ${String(number).padStart(2, '0')}`,
      number <= 15 ? 'test/fast' : 'test/fast-v2',
    );
  await page.reload();
  const rows = page.getByRole('table').locator('tbody tr');
  const names = rows.locator('td:first-child bdi');
  const next = page.getByRole('button', { name: 'Next page', exact: true });
  const previous = page.getByRole('button', { name: 'Previous page', exact: true });
  const model = page.getByRole('searchbox', { name: 'Search keys by name' });
  const apply = page.getByRole('button', { name: 'Apply filters', exact: true });
  const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
  await expect(page.getByText('Showing 1–20 of 21', { exact: true })).toBeVisible();
  await expect(names).toHaveText(
    Array.from({ length: 20 }, (_, index) => `Controls key ${String(21 - index).padStart(2, '0')}`),
  );
  await expect(previous).toBeDisabled();
  await expect(next).toBeEnabled();
  await page.getByRole('button', { name: '2 / 2', exact: true }).click();
  await expect(page.getByText('Showing 21–21 of 21', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '2 / 2', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(names).toHaveText(['Controls key 01']);
  await expect(previous).toBeEnabled();
  await expect(next).toBeDisabled();
  await model.fill('  Controls key 01  ');
  await apply.click();
  await expect(names).toHaveText(['Controls key 01']);
  await expect(previous).toHaveCount(0);
  await expect(next).toHaveCount(0);
  await model.fill('Controls key 22');
  await prepare('Controls key 22', 'test/fast');
  await expect(names).toHaveText(['Controls key 01']);
  await refresh.click();
  await expect(names).toHaveText(['Controls key 01']);
  await expect(model).toHaveValue('Controls key 22');
  await apply.click();
  await expect(names).toHaveText(['Controls key 22']);
  await model.fill('');
  await apply.click();
  await expect(page.getByText('Showing 1–20 of 22', { exact: true })).toBeVisible();
  await next.click();
  await expect(page.getByText('Showing 21–22 of 22', { exact: true })).toBeVisible();
  await expect(names).toHaveText(['Controls key 02', 'Controls key 01']);
  await prepare('Controls key 23', 'test/fast-v2');
  await expect(names).toHaveText(['Controls key 02', 'Controls key 01']);
  await refresh.click();
  await expect(page.getByText('Showing 21–23 of 23', { exact: true })).toBeVisible();
  await expect(names).toHaveText(['Controls key 03', 'Controls key 02', 'Controls key 01']);
  await expect(previous).toBeEnabled();
  await expect(next).toBeDisabled();
  await previous.click();
  await expect(page.getByText('Showing 1–20 of 23', { exact: true })).toBeVisible();
  await expect(names.first()).toHaveText('Controls key 23');
});

test('a selected key expiry persists its exact UTC instant across a reload in a non-UTC browser', async ({
  page,
  auth,
}) => {
  const future = Date.now() + 2 * 86400000;
  const localDate = new Date(future).toISOString().slice(0, 10);
  const utcDate = new Date(future - 86400000).toISOString().slice(0, 10);
  const expectedExpiry = `${utcDate}T17:30:00.000Z`;
  await auth.login('/console/keys');
  const creationBody = Promise.withResolvers<string>();
  await page.route('**/console/keys', async (route) => {
    const request = route.request();
    if (request.method() !== 'POST' || !request.postData()?.includes('Expiry control project'))
      return route.continue();
    try {
      const response = await route.fetch();
      const body = await response.text();
      creationBody.resolve(body);
      await route.fulfill({ response, body });
    } catch (error) {
      creationBody.reject(error);
      throw error;
    }
  });
  const request = await createKeyInBrowser(page, {
    name: 'Expiry control project',
    model: 'test/fast',
    expires: `${localDate}T01:30`,
  });
  expect(
    request.postData()?.includes(expectedExpiry),
    'The selected local time must become UTC',
  ).toBe(true);
  const response = await request.response();
  if (!response) throw new Error('The successful expiry response is missing');
  expect(
    (await creationBody.promise).includes(expectedExpiry),
    'Core must return the selected exact expiry',
  ).toBe(true);
  const row = page.getByRole('row').filter({
    has: page.locator('bdi', { hasText: 'Expiry control project' }),
  });
  const [year, month, day] = localDate.split('-');
  const expectedDate = `${month}/${day}/${year} 01:30:00`;
  await expect(row.locator(`time[datetime="${expectedExpiry}"]`)).toHaveText(expectedDate);
  const reload = await page.reload();
  if (!reload) throw new Error('The persisted key page response is missing');
  expect(
    (await reload.text()).includes(expectedExpiry),
    'A fresh Core list must retain the exact expiry',
  ).toBe(true);
  await expect(page.getByRole('button', { name: 'Next page', exact: true })).toHaveCount(0);
  await expect(page.getByText('Showing 1–1 of 1', { exact: true })).toHaveCount(0);
  await expect(row.locator(`time[datetime="${expectedExpiry}"]`)).toHaveText(expectedDate);
});

test('key filters can be submitted from the keyboard', async ({ page, auth }) => {
  await auth.login('/console/keys');
  await createKeyInBrowser(page, { name: 'Personal project', model: 'test/fast' });
  const details = page.getByRole('button', { name: 'Details · Personal project' });
  await details.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Last used').locator('..').locator('dd')).toHaveText('-');
  await page.keyboard.press('Escape');
  await expect(details).toBeFocused();
  const search = page.getByRole('searchbox', { name: 'Search keys by name' });
  const apply = page.getByRole('button', { name: 'Apply filters', exact: true });
  for (const control of [search, apply]) {
    await expect(control).toBeVisible();
  }
  await expect(page.getByLabel('Filter by exact model ID', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Filter by key status' })).toHaveCount(0);
  await search.fill('Missing project');
  await search.press('Enter');
  await expect(page.getByRole('cell', { name: 'No keys found', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Next page', exact: true })).toHaveCount(0);
  await search.fill('Personal project');
  await search.press('Enter');
  await expect(
    page.getByRole('table').getByText('Personal project', { exact: true }),
  ).toBeVisible();
});

test('inline key switch disables and re-enables a personal key and persists across reload', async ({
  page,
  auth,
}) => {
  await auth.login('/console/keys');
  await createKeyInBrowser(page, { name: 'Toggleable key', model: 'test/fast' });
  const row = page.getByRole('row', { name: /Toggleable key/ });
  const disableSwitch = row.getByRole('switch', { name: 'Disable Toggleable key', exact: true });
  await expect(disableSwitch).toHaveAttribute('aria-checked', 'true');
  await disableSwitch.click();
  await expect(page.getByText('API key disabled', { exact: true })).toBeVisible();
  const enableSwitch = row.getByRole('switch', { name: 'Enable Toggleable key', exact: true });
  await expect(enableSwitch).toHaveAttribute('aria-checked', 'false');
  await expect(row.getByText('Disabled', { exact: true })).toBeVisible();
  await page.reload();
  const reloadedRow = page.getByRole('row', { name: /Toggleable key/ });
  const reloadedEnable = reloadedRow.getByRole('switch', {
    name: 'Enable Toggleable key',
    exact: true,
  });
  await expect(reloadedEnable).toHaveAttribute('aria-checked', 'false');
  await reloadedEnable.click();
  await expect(page.getByText('API key enabled', { exact: true })).toBeVisible();
  await expect(
    reloadedRow.getByRole('switch', { name: 'Disable Toggleable key', exact: true }),
  ).toHaveAttribute('aria-checked', 'true');
  await expect(reloadedRow.getByText('Active', { exact: true })).toBeVisible();
});
