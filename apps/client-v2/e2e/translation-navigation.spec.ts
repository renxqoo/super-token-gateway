import { expect, test } from './support/auth-fixture';

test('public and console message scopes survive client navigation with a persistent locale layout', async ({
  page,
  auth,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (
      message.type() === 'error' &&
      /MISSING_MESSAGE|INVALID_MESSAGE|hydration/i.test(message.text())
    )
      errors.push(message.text());
  });
  await auth.login();
  await page.getByRole('link', { name: 'OneAster home', exact: true }).first().click();
  await expect(page.locator('#home-title')).toBeVisible();
  const documentStartedAt = await page.evaluate(() => performance.timeOrigin);
  await page.getByRole('banner').getByRole('link', { name: 'Console', exact: true }).click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/console$/);
  await expect(page.getByRole('region', { name: 'Dashboard', exact: true })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Workspace navigation', exact: true })
    .getByRole('link', { name: 'Billing', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: 'Wallet', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'OneAster home', exact: true }).first().click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/$/);
  await expect(page.locator('#home-title')).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Main navigation', exact: true })
    .getByRole('link', { name: 'Models', exact: true })
    .click();
  await expect(page.getByRole('searchbox')).toBeVisible();
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(documentStartedAt);
  expect(errors).toEqual([]);
});
