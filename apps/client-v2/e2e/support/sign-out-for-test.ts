import type { Page } from '@playwright/test';

export async function signOutForTest(page: Page) {
  if (!/\/console(?:\/|$)/.test(new URL(page.url()).pathname))
    await page.getByRole('banner').getByRole('link', { name: 'Console', exact: true }).click();
  await page.getByRole('button', { name: 'Personal account', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click();
}
