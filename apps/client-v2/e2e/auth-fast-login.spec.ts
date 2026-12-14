import { selectKeyModels } from './support/key-model-picker';
import { test, expect } from './support/auth-fixture';

test('an immediate key creation after login survives the final authenticated RSC response', async ({
  page,
  auth,
}) => {
  const releaseRefresh = Promise.withResolvers<void>();
  const pendingRefreshes: Promise<void>[] = [];
  let pageRequests = 0;
  const sequence: { event: string; method: string; path: string; rsc: boolean; at: number }[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path === '/login' || path === '/console/keys')
      sequence.push({
        event: 'request',
        method: request.method(),
        path,
        rsc: request.headers().rsc === '1',
        at: performance.now(),
      });
  });
  page.on('response', (response) => {
    const request = response.request();
    const path = new URL(response.url()).pathname;
    if (path === '/login' || path === '/console/keys')
      sequence.push({
        event: 'response',
        method: request.method(),
        path,
        rsc: request.headers().rsc === '1',
        at: performance.now(),
      });
  });
  await page.route('**/console/keys**', async (route) => {
    const request = route.request();
    if (request.method() === 'GET' && request.headers().rsc === '1') {
      pageRequests++;
      if (pageRequests > 1) {
        const pending = Promise.withResolvers<void>();
        pendingRefreshes.push(pending.promise);
        try {
          const response = await route.fetch();
          await releaseRefresh.promise;
          await route.fulfill({ response });
        } finally {
          pending.resolve();
        }
        return;
      }
    }
    await route.continue();
  });
  try {
    await auth.login('/console/keys');
    await page.getByRole('button', { name: 'Create API key', exact: true }).click();
    const form = page.getByRole('dialog', { name: 'Create an API key', exact: true });
    await form.getByLabel('Key name', { exact: true }).fill('Immediate login project');
    await selectKeyModels(page, ['fixture-model']);
    await form.getByLabel('Total budget (CREDITS)', { exact: true }).fill('25.0001');
    releaseRefresh.resolve();
    await Promise.all(pendingRefreshes);
    await expect(form.getByLabel('Key name', { exact: true })).toHaveValue(
      'Immediate login project',
    );
    await form.getByRole('button', { name: 'Create API key', exact: true }).click();
    const secret = page.getByRole('dialog', { name: 'Your new key is ready', exact: true });
    await expect(secret.locator('code')).toHaveText(/^sk-[A-Za-z0-9_-]{43}$/);
    await secret.getByRole('button', { name: "I've saved my key", exact: true }).click();
    await expect(
      page.getByRole('cell').getByText('Immediate login project', { exact: true }),
    ).toBeVisible();
    expect(await auth.control()).toMatchObject({ loginCount: 1, logoutCount: 0, revoked: false });
  } finally {
    releaseRefresh.resolve();
    await test.info().attach('fast-login-request-sequence.json', {
      body: JSON.stringify(sequence, null, 2),
      contentType: 'application/json',
    });
  }
});
