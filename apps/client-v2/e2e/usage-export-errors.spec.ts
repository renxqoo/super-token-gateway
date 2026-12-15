import { expect, test } from './support/browser-fixture';
import { signInForTest } from './support/login-auth-test-user';

test('a failed CSV download preserves the table and a second export succeeds', async ({ page }) => {
  await signInForTest(page);
  const label = 'Export CSV';
  await page.goto('/console/usage');
  await expect(page.getByRole('button', { name: label, exact: true })).toBeEnabled();
  const rows = await page.getByRole('row').count();
  await page.route('**/api/console/requests/export?*', (route) =>
    route.fulfill({
      status: 502,
      contentType: 'application/json',
      body: JSON.stringify({ ok: false, error: { kind: 'invalid-response' } }),
    }),
  );
  await page.getByRole('button', { name: label, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export reconciliation data', exact: true });
  await dialog.getByRole('button', { name: 'Download CSV', exact: true }).click();
  const notification = page.locator('[data-slot="toast"]');
  await expect(notification).toBeVisible();
  await expect(page.locator('table tr')).toHaveCount(rows);
  await expect(dialog.getByRole('button', { name: 'Download CSV', exact: true })).toBeEnabled();
  await notification.locator('[data-slot="toast-close"]').click();
  await expect(notification).toHaveCount(0);
  await page.unroute('**/api/console/requests/export?*');
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download CSV', exact: true }).click();
  expect((await download).suggestedFilename()).toMatch(
    /^oneaster_personal_token-records_\d{8}-\d{8}_(local|utc)\.csv$/,
  );
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('row')).toHaveCount(rows);
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/console\/usage$/);
  await expect(
    page.locator('[data-slot="toast"]').filter({ hasText: 'CSV exported' }),
  ).toBeVisible();
});
