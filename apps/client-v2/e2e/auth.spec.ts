import { expect, test } from './support/auth-fixture';

test('returning to the login tab preserves the draft through the real session action', async ({
  page,
  context,
}) => {
  await page.goto('/login');
  await page.getByLabel('Username', { exact: true }).fill('draft-user');
  await page.getByLabel('Password', { exact: true }).fill('draft-password');
  const other = await context.newPage();
  try {
    await other.goto('/pricing');
    await other.bringToFront();
    await page.bringToFront();
    const restored = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/auth/restore',
    );
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await restored;
    await expect(page.getByLabel('Username', { exact: true })).toHaveValue('draft-user');
    await expect(page.getByLabel('Password', { exact: true })).toHaveValue('draft-password');
    await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeEnabled();
  } finally {
    await other.close();
  }
});

test('a late real login cannot override a requested registration navigation', async ({
  page,
  context,
  auth,
}) => {
  await page.goto('/login');
  await page.getByLabel('Username', { exact: true }).fill(auth.credentials.username);
  await page.getByLabel('Password', { exact: true }).fill(auth.credentials.password);
  const blocked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let held = false;
  await page.route('**/login**', async (route) => {
    const request = route.request();
    if (!held && request.method() === 'POST' && request.headers()['next-action']) {
      held = true;
      blocked.resolve();
      await release.promise;
    }
    await route.continue();
  });
  try {
    await page.getByRole('button', { name: 'Log in', exact: true }).click();
    await blocked.promise;
    await page.getByRole('link', { name: 'Create an account', exact: true }).click();
    const completed = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        Boolean(response.request().headers()['next-action']),
    );
    release.resolve();
    await completed;
    await expect
      .poll(async () =>
        (await context.cookies()).some((cookie) => cookie.name.includes('oneaster-session')),
      )
      .toBe(true);
    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/register(?:\?|$)/);
    await expect(page.getByRole('button', { name: 'Create account', exact: true })).toBeVisible();
    expect(await auth.control()).toMatchObject({ loginCount: 1 });
  } finally {
    release.resolve();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('the trusted ingress replaces forged client address headers before authentication', async ({
  page,
  auth,
}) => {
  await page.setExtraHTTPHeaders({
    'x-oneaster-client-ip': 'invalid, forged',
    'x-oneaster-login-proxy-token': 'forged-browser-proxy-credential',
    'x-forwarded-for': '198.51.100.99',
    'x-real-ip': '198.51.100.99',
  });
  await auth.login();
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  expect(await auth.control()).toMatchObject({ loginCount: 1 });
});

test('password registration creates an account and returns to login without creating a session', async ({
  page,
  auth,
  context,
}) => {
  await page.goto('/login');
  await page.getByRole('link', { name: 'Create an account', exact: true }).click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/register(?:\?|$)/);
  const username = `new_${auth.credentials.username}`;
  await page.getByLabel('Username', { exact: true }).fill(username);
  await page.getByLabel('Password', { exact: true }).fill(auth.credentials.password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login(?:\?|$)/);
  await expect(page.getByLabel('Username', { exact: true })).toHaveValue(username);
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue('');
  expect((await context.cookies()).some((cookie) => cookie.name.includes('oneaster-session'))).toBe(
    false,
  );
  expect(await auth.control()).toMatchObject({ loginCount: 0 });
  await page.getByLabel('Password', { exact: true }).fill(auth.credentials.password);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/console(?:\?|$)/);
});
