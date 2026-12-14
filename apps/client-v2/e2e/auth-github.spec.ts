import { expect, test } from './support/browser-fixture';
import type { Page } from '@playwright/test';

test.use({ userAgent: 'OneAster-GitHub-Browser-Test' });

const sessionCookieName =
  process.env.ONEASTER_E2E_MODE === 'development' ? 'oneaster-session' : '__Host-oneaster-session';

test('GitHub returns through the unlocalized callback and verifies the native second factor', async ({
  page,
  context,
}) => {
  const callbackCode = 'github-browser-test-code';
  const refreshingTab = await context.newPage();
  await refreshingTab.goto('/health/live');
  await page.route('https://github.com/login/oauth/authorize?**', async (route) => {
    const authorize = new URL(route.request().url());
    const callback = new URL(authorize.searchParams.get('redirect_uri') ?? '');
    expect(callback.pathname).toBe('/oauth/github');
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
    callback.searchParams.set('code', callbackCode);
    callback.searchParams.set('state', authorize.searchParams.get('state') ?? '');

    const head = await page.request.head(callback.href, { maxRedirects: 0 });
    expect(head.status()).toBe(405);
    expect(head.headers()['set-cookie']).toBeUndefined();
    await holdAuthLock(refreshingTab);
    await route.fulfill({ status: 302, headers: { Location: callback.href } });
  });

  await page.goto('/login?next=%2Fconsole%2Fkeys');
  const callback = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/oauth/github',
  );
  await page.getByRole('button', { name: 'Continue with GitHub', exact: true }).click();
  const redirected = await callback;
  expect(redirected.status()).toBe(303);
  expect(redirected.headers()['referrer-policy']).toBe('no-referrer');
  expect(redirected.headers()['location']).not.toContain(callbackCode);
  const originalCookie = await redirected.request().headerValue('cookie');
  expect(originalCookie).toContain('__Host-oneaster-github-flow=');
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/github-return\?receipt=[\w-]{22}$/);
  await expect
    .poll(() => page.evaluate(async () => (await navigator.locks.query()).pending?.length))
    .toBeGreaterThan(0);
  expect((await context.cookies()).map(({ name }) => name)).not.toContain(sessionCookieName);
  expect((await context.cookies()).map(({ name }) => name)).not.toContain(
    '__Host-oneaster-github-mfa',
  );
  await refreshingTab.evaluate(() => window.dispatchEvent(new Event('release-test-auth-lock')));
  await refreshingTab.close();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login\?.*github=verify/);

  const factor = page.getByRole('textbox', { name: 'Verification code' });
  await expect(factor).toBeVisible();
  const cookies = await context.cookies();
  expect(cookies).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        name: '__Host-oneaster-github-mfa',
        httpOnly: true,
        secure: true,
      }),
    ]),
  );
  expect(cookies.some(({ name }) => name === sessionCookieName)).toBe(false);
  const duplicate = await page.request.get(redirected.url(), {
    headers: { cookie: originalCookie ?? '' },
    maxRedirects: 0,
  });
  expect(duplicate.status()).toBe(303);
  expect(duplicate.headers()['location']).toBe(redirected.headers()['location']);
  expect(duplicate.headers()['set-cookie']).toContain('__Host-oneaster-github-return-');
  expect(duplicate.headers()['set-cookie']).not.toContain('__Host-oneaster-github-mfa');
  expect(
    (await context.cookies()).find(({ name }) => name === '__Host-oneaster-github-mfa'),
  ).toEqual(cookies.find(({ name }) => name === '__Host-oneaster-github-mfa'));
  await page.reload();
  await expect(factor).toBeVisible();
  await factor.fill('123456');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await factor.fill('246810');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/console\/keys$/);
  const authenticated = await context.cookies();
  expect(authenticated.some(({ name }) => name === '__Host-oneaster-github-mfa')).toBe(false);
  expect(authenticated).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: sessionCookieName, httpOnly: true, secure: true }),
    ]),
  );
});

async function holdAuthLock(page: Page) {
  await page.evaluate(async () => {
    const acquired = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    window.addEventListener('release-test-auth-lock', () => released.resolve(), { once: true });
    void navigator.locks.request('oneaster-auth', async () => {
      acquired.resolve();
      await released.promise;
    });
    await acquired.promise;
  });
}

test('Create account offers GitHub authorization before any password registration is submitted', async ({
  page,
}) => {
  await page.route('https://github.com/login/oauth/authorize?**', (route) =>
    route.fulfill({ status: 200, body: 'GitHub authorization fixture' }),
  );
  await page.goto('/register?next=%2Fconsole%2Fkeys');
  await expect(page.getByRole('button', { name: 'Create account', exact: true })).toBeVisible();
  const github = page.getByRole('button', { name: 'Continue with GitHub', exact: true });
  await expect(github).toBeVisible();
  const authorization = page.waitForRequest(
    (request) =>
      new URL(request.url()).origin === 'https://github.com' &&
      new URL(request.url()).pathname === '/login/oauth/authorize',
  );
  await github.click();
  const url = new URL((await authorization).url());
  expect(new URL(url.searchParams.get('redirect_uri') ?? '').pathname).toBe('/oauth/github');
  expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  await expect(page.getByText('GitHub authorization fixture', { exact: true })).toBeVisible();
});
