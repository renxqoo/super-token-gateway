import { authSessionCookieName } from './support/auth-control';
import { test, expect } from './support/auth-fixture';
import { signOutForTest } from './support/sign-out-for-test';

test('guest console buttons open login and return to the selected page after sign-in', async ({
  page,
  auth,
}) => {
  await page.goto('/');
  const consoleLink = page.getByRole('banner').getByRole('link', { name: 'Console', exact: true });
  await expect(consoleLink).toHaveAttribute('href', '/login?next=%2Fconsole');
  await consoleLink.click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login\?next=%2Fconsole$/);
  await page.getByLabel('Username', { exact: true }).fill(auth.credentials.username);
  await page.getByLabel('Password', { exact: true }).fill(auth.credentials.password);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/console$/);
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
});

test('anonymous access to every console page redirects to login', async ({ page }) => {
  for (const target of [
    '/console',
    '/console/keys',
    '/console/usage',
    '/console/billing',
    '/console/billing/ledger',
    '/console/recharges/123e4567-e89b-42d3-a456-426614174000',
  ]) {
    await page.goto(`/en${target}`);
    await expect(page).toHaveURL(
      (url) => url.pathname === '/login' && url.searchParams.get('next') === target,
    );
  }
});

test('console button opens login when session restoration is unavailable', async ({
  page,
  auth,
  context,
}) => {
  await auth.login();
  const cookie = (await context.cookies()).find((value) => value.name === authSessionCookieName);
  await auth.control({ self: 'unavailable' });
  const initialReads = (await auth.control()).selfCount;
  await page.goto('/zh');
  await expect.poll(async () => (await auth.control()).selfCount).toBeGreaterThan(initialReads);
  const consoleLink = page.getByRole('banner').getByRole('link', { name: '控制台', exact: true });
  await expect(consoleLink).toHaveAttribute('href', '/zh/login?next=%2Fconsole');
  await consoleLink.click();
  await expect(page).toHaveURL(/\/zh\/login\?next=%2Fconsole$/);
  await expect(page.getByRole('form')).toBeVisible();
  expect(
    (await context.cookies()).find((value) => value.name === authSessionCookieName)?.value,
  ).toBe(cookie?.value);
});

test('home console actions lead to login for guests and the console after login', async ({
  page,
  auth,
}) => {
  await page.goto('/zh');
  const closing = page.locator('#get-key').getByRole('link', { name: /^获取 API 密钥/ });
  const consoleEntry = page.getByRole('banner').getByRole('link', { name: '控制台', exact: true });
  await expect(closing).toHaveAttribute('href', '/zh/login?next=%2Fconsole');
  await expect(consoleEntry).toHaveAttribute('href', '/zh/login?next=%2Fconsole');
  await closing.click();
  await expect(page).toHaveURL(/\/zh\/login\?next=%2Fconsole$/);
  await auth.login('/zh/console');
  await page.goto('/zh');
  await expect(closing).toHaveAttribute('href', '/zh/console');
  await expect(consoleEntry).toHaveAttribute('href', '/zh/console');
  await closing.click();
  await expect(page).toHaveURL(/\/zh\/console$/);
});

test('duplicate registration preserves the draft and does not create a session', async ({
  page,
  context,
  auth,
}) => {
  await page.goto('/register');
  await page.getByLabel('Username', { exact: true }).fill(auth.credentials.username);
  await page.getByLabel('Password', { exact: true }).fill(auth.credentials.password);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.locator('form [role="alert"]')).toBeVisible();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/register$/);
  await expect(page.getByLabel('Username', { exact: true })).toHaveValue(auth.credentials.username);
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue(auth.credentials.password);
  await expect(page.getByRole('button', { name: 'Create account', exact: true })).toBeEnabled();
  expect(
    (await context.cookies()).filter((cookie) => cookie.name.includes('oneaster-session')),
  ).toEqual([]);
  expect(await auth.control()).toMatchObject({ loginCount: 0 });
  await page.goto('/console/keys');
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login\?next=%2Fconsole%2Fkeys/);
});

test('Core login survives reload and logs out with a secure sealed cookie', async ({
  page,
  context,
  auth,
}) => {
  await auth.login();
  const cookie = (await context.cookies()).find((value) => value.name === authSessionCookieName);
  expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Lax', path: '/' });
  expect(cookie?.value).not.toContain('oneaster-e2e-access');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  await signOutForTest(page);
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login(?:\?|$)/);
  expect((await context.cookies()).filter((value) => value.name === authSessionCookieName)).toEqual(
    [],
  );
  expect(await auth.control()).toMatchObject({ logoutCount: 1, revoked: true });
  await page.goto('/console');
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login\?next=/);
});

test('Core me401 clears the sealed session and returns to login', async ({
  page,
  context,
  auth,
}) => {
  await auth.login();
  await auth.control({ self: 'unauthenticated' });
  await page.reload();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login(?:\?|$)/);
  expect((await context.cookies()).filter((value) => value.name === authSessionCookieName)).toEqual(
    [],
  );
  expect((await auth.control()).selfCount).toBeGreaterThan(0);
});

test('Core me503 preserves credentials and a deliberate retry restores the session', async ({
  page,
  context,
  auth,
}) => {
  await auth.login();
  const original = (await context.cookies()).find(
    (value) => value.name === authSessionCookieName,
  )?.value;
  await auth.control({ self: 'unavailable' });
  await page.reload();
  await expect(page.getByRole('alert').filter({ hasText: 'Unable to connect.' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toHaveCount(0);
  expect(
    (await context.cookies()).find((value) => value.name === authSessionCookieName)?.value,
  ).toBe(original);
  await auth.control({ self: 'success' });
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  expect((await auth.control()).selfCount).toBeGreaterThan(1);
});

test('HTML, scripts, browser storage and Server Action responses expose no upstream credentials', async ({
  page,
  context,
  auth,
}) => {
  const responses: Promise<string>[] = [];
  page.on('response', (response) => {
    if (response.request().method() === 'POST') responses.push(response.text().catch(() => ''));
  });
  await auth.login();
  const html = await page.content();
  const publicResponse = await page.request.get('/console');
  const documentHtml = await publicResponse.text();
  const browserValues = await page.evaluate(() => ({
    cookie: document.cookie,
    local: Object.fromEntries(
      Object.keys(localStorage).map((key) => [key, localStorage.getItem(key)]),
    ),
    session: Object.fromEntries(
      Object.keys(sessionStorage).map((key) => [key, sessionStorage.getItem(key)]),
    ),
  }));
  const scriptUrls = await page
    .locator('script[src]')
    .evaluateAll((scripts) =>
      scripts.map((script) => script.getAttribute('src')).filter((value) => value !== null),
    );
  const scripts = await Promise.all(
    scriptUrls.map(async (url) => (await page.request.get(url)).text()),
  );
  const visible = [
    html,
    documentHtml,
    JSON.stringify(browserValues),
    ...(await Promise.all(responses)),
    ...scripts,
  ].join('\n');
  for (const secret of [
    'oneaster-e2e-access',
    'oneaster-e2e-private-management',
    auth.credentials.password,
  ])
    expect(visible).not.toContain(secret);
  expect(browserValues.cookie).not.toContain(authSessionCookieName);
  expect(
    (await context.cookies()).filter((cookie) => cookie.name.includes('oneaster-session')),
  ).toHaveLength(1);
});

test('a malformed Core login response never establishes a session', async ({
  page,
  context,
  auth,
}) => {
  await auth.control({ malformedLogin: true });
  await page.goto('/login');
  await page.getByLabel('Username', { exact: true }).fill(auth.credentials.username);
  await page.getByLabel('Password', { exact: true }).fill(auth.credentials.password);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(
    page.locator('form [role="alert"]', {
      hasText: 'The service returned an unexpected response. Please try again.',
    }),
  ).toBeVisible();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login$/);
  expect(
    (await context.cookies()).filter((value) => value.name.includes('oneaster-session')),
  ).toEqual([]);
  expect(await auth.control()).toMatchObject({ loginCount: 1 });
});

test('native access expiry refreshes without another login and retains wallet identity', async ({
  page,
  context,
  auth,
}) => {
  await auth.control({ loginExpiresInMs: 10000 });
  await auth.login('/console/billing');
  const initial = (await context.cookies()).find((cookie) => cookie.name === authSessionCookieName);
  expect(initial).toBeDefined();
  const before = await auth.control();
  const accessDeadline = Date.now() + 10000;
  await expect.poll(() => Date.now(), { timeout: 15000 }).toBeGreaterThanOrEqual(accessDeadline);
  await expect
    .poll(
      async () => {
        await page.reload();
        return (await auth.control()).refreshCount;
      },
      { timeout: 15000 },
    )
    .toBeGreaterThan(before.refreshCount);
  await expect
    .poll(async () =>
      (await context.cookies()).some(
        (cookie) =>
          cookie.name.startsWith(`${authSessionCookieName}-refresh-`) &&
          cookie.httpOnly &&
          cookie.secure,
      ),
    )
    .toBe(true);
  const active = (await context.cookies()).find((cookie) => cookie.name === authSessionCookieName);
  expect(active?.value === initial?.value).toBe(true);
  await page.reload();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/console\/billing$/);
  await expect(page.getByText('123.4567', { exact: true }).first()).toBeVisible();
  expect(await auth.control()).toMatchObject({
    id: before.id,
    username: before.username,
    loginCount: 1,
    logoutCount: 0,
  });
});

test('regression: native access expiry refreshes silently via /api/auth/restore without remounting console pages or closing dialogs', async ({
  page,
  context,
  auth,
}) => {
  const before = await auth.control({ loginExpiresInMs: 8000 });
  await auth.login('/console/keys');
  await expect(
    page.getByRole('heading', { name: 'API keys', exact: true, level: 1 }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Create API key', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Create an API key', exact: true });
  const serverActions: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.headers()['next-action'])
      serverActions.push(request.url());
  });
  const restored = page.waitForResponse(
    async (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/auth/restore' &&
      response.status() === 200 &&
      Boolean(
        (await response.headerValue('set-cookie'))?.includes(`${authSessionCookieName}-refresh-`),
      ),
  );
  await dialog.getByLabel('Key name', { exact: true }).fill('Draft survives refresh');
  await restored;
  expect((await auth.control()).refreshCount).toBeGreaterThan(before.refreshCount);
  expect(serverActions).toEqual([]);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Key name', { exact: true })).toHaveValue(
    'Draft survives refresh',
  );
  await expect
    .poll(async () =>
      (await context.cookies()).some(
        (cookie) =>
          cookie.name.startsWith(`${authSessionCookieName}-refresh-`) &&
          cookie.httpOnly &&
          cookie.secure,
      ),
    )
    .toBe(true);
});
