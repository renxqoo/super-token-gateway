import { expect, test } from './support/auth-fixture';

test.use({ userAgent: 'OneAster-Auth-Site-Status-Browser-Test' });

test.describe.configure({ mode: 'serial' });

for (const mode of ['login', 'register'] as const) {
  test(`${mode} SSR status failure recovers through one real public GET before the current explicit submission`, async ({
    page,
    auth,
  }) => {
    await auth.control({ publicAuthStatusUnavailable: true });
    const requests: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('/api/auth/site-status')) requests.push(request.url());
    });
    try {
      await page.goto(`/${mode}`);
      const afterSsr = await auth.control();
      expect(afterSsr.statusReadCount).toBe(1);
      expect(requests).toHaveLength(0);
      const username =
        mode === 'login' ? auth.credentials.username : `new_${auth.credentials.username}`;
      let beforeMutationCount = -1;
      let afterMutationCount = -1;
      let mutationBody = '';
      await page.route(`**/${mode}**`, async (route) => {
        const request = route.request();
        if (
          request.method() === 'POST' &&
          request.headers()['next-action'] &&
          request.postData()?.includes(JSON.stringify(username))
        ) {
          beforeMutationCount = (await auth.control()).statusReadCount;
          const response = await route.fetch();
          mutationBody = await response.text();
          afterMutationCount = (await auth.control()).statusReadCount;
          await statusResponse;
          await route.fulfill({ response });
          return;
        }
        await route.continue();
      });
      await page.getByLabel('Username', { exact: true }).fill(username);
      await page.getByLabel('Password', { exact: true }).fill(auth.credentials.password);
      await auth.control({ publicAuthStatusUnavailable: false });
      const statusResponse = page
        .waitForResponse((response) => response.url().includes('/api/auth/site-status'))
        .then(async (response) => {
          const body: unknown = await response.json();
          return { response, body };
        });
      const [{ response, body }] = await Promise.all([
        statusResponse,
        page
          .getByRole('button', {
            name: mode === 'login' ? 'Log in' : 'Create account',
            exact: true,
          })
          .click(),
      ]);
      expect(response.request().method()).toBe('GET');
      expect(response.status()).toBe(200);
      expect(response.headers()['cache-control']).toBe('no-store');
      expect(response.headers()['x-content-type-options']).toBe('nosniff');
      expect(body).toEqual({
        ok: true,
        data: {
          registerEnabled: true,
          passwordRegisterEnabled: true,
          emailVerificationRequired: false,
          passwordLoginEnabled: true,
        },
      });
      await expect(page).toHaveURL(
        mode === 'login' ? /^https?:\/\/[^/]+\/console$/ : /^https?:\/\/[^/]+\/login(?:\?|$)/,
      );
      expect(requests).toHaveLength(1);
      expect(beforeMutationCount).toBe(2);
      expect(afterMutationCount).toBe(mode === 'login' ? 4 : 3);
      if (mode === 'login') expect(mutationBody).toContain('siteStatusUpdatedAt');
      const completed = await auth.control();
      expect(completed.loginCount).toBe(mode === 'login' ? 1 : 0);
      expect(completed.statusReadCount).toBe(4);
    } finally {
      await auth.control({ publicAuthStatusUnavailable: false });
    }
  });
}

test('successful SSR configuration needs zero public GETs before login', async ({ page, auth }) => {
  let reads = 0;
  page.on('request', (request) => {
    if (request.url().includes('/api/auth/site-status')) reads++;
  });
  await page.goto('/login');
  await page.getByLabel('Username', { exact: true }).fill(auth.credentials.username);
  await page.getByLabel('Password', { exact: true }).fill(auth.credentials.password);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/console$/);
  expect(reads).toBe(0);
  expect(await auth.control()).toMatchObject({ loginCount: 1, statusReadCount: 3 });
});

test('real public BFF rejects foreign origins and query parameters before Core while accepting no owner or Origin', async ({
  page,
  auth,
}) => {
  const forbidden = await page.request.get('/api/auth/site-status', {
    headers: { Origin: 'https://foreign.test' },
  });
  expect(forbidden.status()).toBe(403);
  expect(await forbidden.json()).toEqual({ ok: false, error: { kind: 'forbidden' } });
  const invalid = await page.request.get('/api/auth/site-status?owner=7');
  expect(invalid.status()).toBe(400);
  expect((await auth.control()).statusReadCount).toBe(0);
  const valid = await page.request.get('/api/auth/site-status');
  expect(valid.status()).toBe(200);
  expect(valid.headers()['access-control-allow-origin']).toBeUndefined();
  expect((await auth.control()).statusReadCount).toBe(1);
});

for (const mode of ['login', 'register'] as const) {
  test(`offline ${mode} status recovery ends the submission and reconnect requires another explicit click`, async ({
    page,
    context,
    auth,
  }) => {
    await auth.control({ publicAuthStatusUnavailable: true });
    let reads = 0;
    let submissions = 0;
    const username =
      mode === 'login' ? auth.credentials.username : `new_${auth.credentials.username}`;
    page.on('request', (request) => {
      if (request.url().includes('/api/auth/site-status')) reads++;
      if (
        request.method() === 'POST' &&
        request.headers()['next-action'] &&
        request.postData()?.includes(JSON.stringify(username))
      )
        submissions++;
    });
    try {
      await page.goto(`/${mode}`);
      await page.getByLabel('Username', { exact: true }).fill(username);
      await page.getByLabel('Password', { exact: true }).fill(auth.credentials.password);
      await context.setOffline(true);
      await page.waitForFunction(() => !navigator.onLine);
      await page
        .getByRole('button', { name: mode === 'login' ? 'Log in' : 'Create account', exact: true })
        .click();
      await expect(page.getByRole('form')).toHaveAttribute('aria-busy', 'false');
      expect(reads).toBe(2);
      expect(submissions).toBe(0);
      await page.clock.install();
      await page.clock.runFor(20000);
      await auth.control({ publicAuthStatusUnavailable: false });
      await context.setOffline(false);
      await page.waitForFunction(() => navigator.onLine);
      await page.clock.runFor(5000);
      expect(reads).toBe(2);
      expect(submissions).toBe(0);
      await expect(page).toHaveURL(new RegExp(`^https?://[^/]+/${mode}$`));
      await expect(page.getByLabel('Username', { exact: true })).toHaveValue(username);
      await expect(page.getByLabel('Password', { exact: true })).toHaveValue(
        auth.credentials.password,
      );
      await page
        .getByRole('button', { name: mode === 'login' ? 'Log in' : 'Create account', exact: true })
        .click();
      await expect(page).toHaveURL(
        mode === 'login' ? /^https?:\/\/[^/]+\/console$/ : /^https?:\/\/[^/]+\/login(?:\?|$)/,
      );
      expect(reads).toBe(3);
      expect(submissions).toBe(1);
      expect((await auth.control()).loginCount).toBe(mode === 'login' ? 1 : 0);
    } finally {
      await context.setOffline(false);
      await auth.control({ publicAuthStatusUnavailable: false });
    }
  });
}
