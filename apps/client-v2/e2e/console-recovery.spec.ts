import type { Page } from '@playwright/test';
import { selectKeyModels } from './support/key-model-picker';
import { authSessionCookieName } from './support/auth-control';
import { test, expect } from './support/auth-fixture';

async function waitForDashboardRead(page: Page) {
  const dashboard = page.getByRole('region', { name: 'Dashboard', exact: true });
  await expect(dashboard.locator('dl').locator('dd').first()).toHaveText('121');
  await expect(dashboard).toHaveAttribute('aria-busy', 'false');
  const wallet = page.getByRole('region', { name: 'Wallet', exact: true });
  await expect(wallet).toHaveAttribute('aria-busy', 'false');
  await expect(wallet.getByText('Balance', { exact: true }).locator('..')).toContainText(
    '123.4567 Credits',
  );
}

test('cached console layout redirects a me401 page navigation to login and removes private content', async ({
  page,
  context,
  auth,
}) => {
  await auth.login('/console');
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  await waitForDashboardRead(page);
  await page
    .locator('html')
    .evaluate((element) => element.setAttribute('data-recovery-navigation', 'retained'));
  const before = await auth.control({ self: 'unauthenticated' });
  await page
    .getByRole('navigation', { name: 'Workspace navigation', exact: true })
    .getByRole('link', { name: 'API keys', exact: true })
    .click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login\?next=%2Fconsole%2Fkeys$/);
  await expect(page.locator('html')).toHaveAttribute('data-recovery-navigation', 'retained');
  await expect(page.getByRole('heading', { name: 'Welcome back', exact: true })).toBeVisible();
  await expect(
    page.getByRole('navigation', { name: 'Workspace navigation', exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Create API key', exact: true })).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(
    (await context.cookies()).filter((cookie) => cookie.name === authSessionCookieName),
  ).toEqual([]);
  const after = await auth.control();
  expect(after.selfCount).toBeGreaterThan(before.selfCount);
  expect(after).toMatchObject({ loginCount: 1, logoutCount: 0, revoked: false });
});

test('cached console layout shows a retryable me503 page navigation and restores the same account target', async ({
  page,
  context,
  auth,
}) => {
  await auth.login('/console');
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  const original = (await context.cookies()).find(
    (cookie) => cookie.name === authSessionCookieName,
  )?.value;
  expect(original).toBeTruthy();
  await page
    .locator('html')
    .evaluate((element) => element.setAttribute('data-recovery-navigation', 'retained'));
  await auth.control({ self: 'unavailable' });
  await page
    .getByRole('navigation', { name: 'Workspace navigation', exact: true })
    .getByRole('link', { name: 'API keys', exact: true })
    .click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/console\/keys$/);
  await expect(page.getByRole('alert').filter({ hasText: 'Unable to connect.' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try again', exact: true })).toBeEnabled();
  await expect(page.getByRole('heading', { name: 'API keys', exact: true, level: 1 })).toHaveCount(
    0,
  );
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(
    (await context.cookies()).find((cookie) => cookie.name === authSessionCookieName)?.value,
  ).toBe(original);
  await auth.control({ self: 'success' });
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'API keys', exact: true, level: 1 }),
  ).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'Unable to connect.' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Create API key', exact: true })).toBeEnabled();
  await expect(page.locator('html')).toHaveAttribute('data-recovery-navigation', 'retained');
  expect(
    (await context.cookies()).find((cookie) => cookie.name === authSessionCookieName)?.value,
  ).toBe(original);
  expect(await auth.control()).toMatchObject({ loginCount: 1, logoutCount: 0, revoked: false });
});

test('a key list GET me401 removes the one-time secret portal before session restoration completes', async ({
  page,
  context,
  auth,
}) => {
  const keyName = `Terminal ${auth.credentials.username}`;
  await auth.login('/console/keys');
  await page.getByRole('button', { name: 'Create API key', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Create an API key', exact: true });
  await form.getByLabel('Key name', { exact: true }).fill(keyName);
  await selectKeyModels(page, ['fixture-model']);
  await form.getByLabel('Total budget (CREDITS)', { exact: true }).fill('25.0001');
  const listRequested = Promise.withResolvers<void>();
  const releaseList = Promise.withResolvers<void>();
  const listFailure = Promise.withResolvers<string>();
  const restoreRequested = Promise.withResolvers<void>();
  const releaseRestore = Promise.withResolvers<void>();
  await page.route('**/api/console/keys?*', async (route) => {
    listRequested.resolve();
    await releaseList.promise;
    try {
      const actualResponse = await route.fetch();
      listFailure.resolve(await actualResponse.text());
      await route.fulfill({ response: actualResponse });
    } catch (error) {
      listFailure.reject(error);
      throw error;
    }
  });
  await page.route('**/api/auth/restore', async (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      restoreRequested.resolve();
      await releaseRestore.promise;
    }
    await route.continue();
  });
  try {
    await form.getByRole('button', { name: 'Create API key', exact: true }).click();
    const secret = page.getByRole('dialog', { name: 'Your new key is ready', exact: true });
    await expect(secret).toBeVisible();
    const revealed = await secret.locator('code').innerText();
    expect(revealed).toMatch(/^sk-[A-Za-z0-9_-]{43}$/);
    await listRequested.promise;
    await auth.control({ self: 'unauthenticated' });
    releaseList.resolve();
    expect(await listFailure.promise).toMatch(/"kind"\s*:\s*"unauthenticated"/);
    await restoreRequested.promise;
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(revealed);
    releaseRestore.resolve();
    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login\?next=%2Fconsole%2Fkeys$/);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(revealed);
    expect(
      (await context.cookies()).filter((cookie) => cookie.name === authSessionCookieName),
    ).toEqual([]);
    expect(await auth.control()).toMatchObject({ loginCount: 1, logoutCount: 0, revoked: false });
  } finally {
    releaseList.resolve();
    releaseRestore.resolve();
  }
});
