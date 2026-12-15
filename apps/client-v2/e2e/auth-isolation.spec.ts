import { selectKeyModels } from './support/key-model-picker';
import { authSessionCookieName } from './support/auth-control';
import { test, expect } from './support/auth-fixture';
import { controlAuthTest } from './support/auth-control';
import { signOutForTest } from './support/sign-out-for-test';

test('logging out in another tab removes the first tab personal content and redirects it', async ({
  page,
  context,
  auth,
}) => {
  await auth.login();
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  const other = await context.newPage();
  try {
    await other.goto('/console/keys');
    await expect(
      other.getByRole('heading', { name: 'API keys', exact: true, level: 1 }),
    ).toBeVisible();
    await signOutForTest(other);
    await expect(other).toHaveURL(/^https?:\/\/[^/]+\/login(?:\?|$)/);
    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login(?:\?|$)/);
    await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toHaveCount(0);
    await expect(
      page.getByRole('navigation', { name: 'Workspace navigation', exact: true }),
    ).toHaveCount(0);
    expect(
      (await context.cookies()).filter((cookie) => cookie.name === authSessionCookieName),
    ).toEqual([]);
    expect(await auth.control()).toMatchObject({ logoutCount: 1, revoked: true });
  } finally {
    await other.close();
  }
});

test('logout503 retains the original cookie and account until a deliberate retry succeeds', async ({
  page,
  context,
  auth,
}) => {
  await auth.login();
  const original = (await context.cookies()).find(
    (cookie) => cookie.name === authSessionCookieName,
  )?.value;
  expect(original).toBeTruthy();
  await auth.control({ logout: 'unavailable' });
  await signOutForTest(page);
  const menu = page.getByRole('menu');
  await expect(page.locator('[data-slot="toast"][data-type="error"]')).toBeVisible();
  await expect(menu.getByText(auth.credentials.username, { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/console$/);
  expect(
    (await context.cookies()).find((cookie) => cookie.name === authSessionCookieName)?.value,
  ).toBe(original);
  expect(await auth.control()).toMatchObject({ logoutCount: 1, revoked: false });
  await auth.control({ logout: 'success' });
  await menu.getByRole('menuitem', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login(?:\?|$)/);
  expect(
    (await context.cookies()).filter((cookie) => cookie.name === authSessionCookieName),
  ).toEqual([]);
  expect(await auth.control()).toMatchObject({ logoutCount: 2, revoked: true });
});

test('pending logout allows Escape dismissal and reopening without sending a second request', async ({
  page,
  auth,
}) => {
  await auth.login();
  await expect(page.getByRole('button', { name: 'Personal account', exact: true })).toBeVisible();
  const release = Promise.withResolvers<void>();
  const requested = Promise.withResolvers<void>();
  await page.route('**/console', async (route) => {
    const request = route.request();
    if (request.method() === 'POST' && request.headers()['next-action']) {
      requested.resolve();
      await release.promise;
    }
    await route.continue();
  });
  try {
    await signOutForTest(page);
    await requested.promise;
    const account = page.getByRole('button', { name: 'Personal account', exact: true });
    await expect(page.getByRole('menuitem', { name: 'Signing out…' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(account).toBeFocused();
    await account.click();
    await expect(page.getByRole('menuitem', { name: 'Signing out…' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    release.resolve();
    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login(?:\?|$)/);
    expect(await auth.control()).toMatchObject({ logoutCount: 1, revoked: true });
  } finally {
    release.resolve();
  }
});

test('a server key created by one account does not survive logout and another account login', async ({
  page,
  auth,
}) => {
  const keyName = `Private ${auth.credentials.username}`;
  await auth.login('/console/keys');
  await page.getByRole('button', { name: 'Create API key', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Create an API key', exact: true });
  await form.getByLabel('Key name', { exact: true }).fill(keyName);
  await selectKeyModels(page, ['fixture-model']);
  await form.getByLabel('Total budget (CREDITS)', { exact: true }).fill('25.50');
  await form.getByRole('button', { name: 'Create API key', exact: true }).click();
  const secret = page.getByRole('dialog', { name: 'Your new key is ready', exact: true });
  await expect(secret.locator('code')).toHaveText(/^sk-[A-Za-z0-9_-]+$/);
  await secret.getByRole('button', { name: "I've saved my key", exact: true }).click();
  const navigation = page.getByRole('navigation', { name: 'Workspace navigation', exact: true });
  await navigation.getByRole('link', { name: 'Overview', exact: true }).click();
  await navigation.getByRole('link', { name: 'API keys', exact: true }).click();
  const key = page.getByRole('cell').getByText(keyName, { exact: true });
  await expect(key).toBeVisible();
  await signOutForTest(page);
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login(?:\?|$)/);
  const other = { username: `${auth.credentials.username}b`, password: 'local-browser-password' };
  await controlAuthTest(page.request, other, { reset: true });
  await page.locator('input[name="username"]').fill(other.username);
  await page.locator('input[name="password"]').fill(other.password);
  await page.locator('form button[type="submit"]').click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/console\/keys$/);
  await expect(
    page.getByRole('heading', { name: 'API keys', exact: true, level: 1 }),
  ).toBeVisible();
  await expect(key).toHaveCount(0);
  await page.getByRole('searchbox').fill(keyName);
  await expect(page.getByRole('cell', { name: 'No keys found', exact: true })).toBeVisible();
  expect(await auth.control()).toMatchObject({ revoked: true });
  expect(await controlAuthTest(page.request, other)).toMatchObject({
    loginCount: 1,
    revoked: false,
  });
});

test('a forged Origin on the real login Server Action is rejected before the upstream login', async ({
  page,
  context,
  auth,
}) => {
  await page.goto('/login');
  await page.locator('input[name="username"]').fill(auth.credentials.username);
  await page.locator('input[name="password"]').fill(auth.credentials.password);
  const observed = Promise.withResolvers<{ status: number; content: string }>();
  await page.route('**/login', async (route) => {
    const request = route.request();
    if (request.method() !== 'POST' || !request.headers()['next-action']) return route.continue();
    const rejected = await route.fetch({
      headers: { ...request.headers(), origin: 'https://attacker.invalid' },
      maxRedirects: 0,
    });
    const content = await rejected.text();
    observed.resolve({ status: rejected.status(), content });
    return route.fulfill({ response: rejected, body: content });
  });
  await page.locator('form button[type="submit"]').click();
  const { status, content } = await observed.promise;
  const rejectedByNext = status >= 400;
  const rejectedByBff = /"ok"\s*:\s*false[\s\S]*"kind"\s*:\s*"forbidden"/.test(content);
  expect(rejectedByNext || rejectedByBff).toBe(true);
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login$/);
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toHaveCount(0);
  expect(
    (await context.cookies()).filter((cookie) => cookie.name.includes('oneaster-session')),
  ).toEqual([]);
  expect(await auth.control()).toMatchObject({ loginCount: 0 });
});

test('anonymous console HTML and Flight responses contain no protected request or key data', async ({
  request,
}) => {
  const markers = ['core-private-request', '1234567', 'oneaster-e2e-access', 'Private e2e'];
  const formats: { name: string; path: string; headers: Record<string, string> }[] = [
    { name: 'HTML', path: '/console', headers: { Cookie: '' } },
    { name: 'Flight', path: '/console?_rsc', headers: { Cookie: '', RSC: '1' } },
  ];
  for (const format of formats) {
    const response = await request.get(format.path, { headers: format.headers, maxRedirects: 3 });
    const body = await response.text();
    if (format.name === 'Flight')
      expect(response.headers()['content-type']).toContain('text/x-component');
    expect(response.status()).toBe(200);
    const leaked = markers.flatMap((marker) => {
      const index = body.indexOf(marker);
      return index < 0
        ? []
        : [{ marker, excerpt: body.slice(Math.max(0, index - 80), index + marker.length + 80) }];
    });
    if (leaked.length > 0)
      await test.info().attach(`${format.name.toLowerCase()}-protected-data.json`, {
        body: JSON.stringify(
          { status: response.status(), contentType: response.headers()['content-type'], leaked },
          null,
          2,
        ),
        contentType: 'application/json',
      });
    expect
      .soft(
        leaked.map((entry) => entry.marker),
        `${format.name} must exclude protected child-page data for an anonymous request`,
      )
      .toEqual([]);
  }
});

test('an unavailable foreground restore in a browser without BroadcastChannel removes a portalled key secret and restores the same account store without reopening it', async ({
  page,
  auth,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'BroadcastChannel', { value: undefined, configurable: true });
  });
  const keyName = `Recovery ${auth.credentials.username}`;
  await auth.login('/console/keys');
  await page.getByRole('button', { name: 'Create API key', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Create an API key', exact: true });
  await form.getByLabel('Key name', { exact: true }).fill(keyName);
  await selectKeyModels(page, ['fixture-model']);
  await form.getByLabel('Total budget (CREDITS)', { exact: true }).fill('15.25');
  await form.getByRole('button', { name: 'Create API key', exact: true }).click();
  const secret = page.getByRole('dialog', { name: 'Your new key is ready', exact: true });
  await expect(secret).toBeVisible();
  const revealed = await secret.locator('code').innerText();
  expect(revealed).toMatch(/^sk-[A-Za-z0-9_-]+$/);
  await auth.control({ self: 'unavailable' });
  await page.bringToFront();
  expect(await page.evaluate(() => document.visibilityState)).toBe('visible');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByRole('alert').filter({ hasText: 'Unable to connect.' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(revealed);
  await expect(page.getByRole('heading', { name: 'API keys', exact: true, level: 1 })).toHaveCount(
    0,
  );
  const retry = page.getByRole('button', { name: 'Try again', exact: true });
  await expect(retry).toBeEnabled();
  await auth.control({ self: 'success' });
  await retry.click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/console\/keys$/);
  await expect(
    page.getByRole('heading', { name: 'API keys', exact: true, level: 1 }),
  ).toBeVisible();
  await expect(page.getByRole('table').getByText(keyName, { exact: true })).toBeVisible();
  await expect(
    page.getByRole('dialog', { name: 'Your new key is ready', exact: true }),
  ).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(revealed);
  expect(await auth.control()).toMatchObject({ revoked: false });
});
