import { test, expect } from './support/auth-fixture';

test('a failed key submission retains the draft and can be retried from the notification', async ({
  page,
  auth,
}) => {
  await auth.login('/console/keys');
  await page.getByRole('button', { name: 'Create API key', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Create an API key', exact: true });
  await form.getByRole('button', { name: 'Create API key', exact: true }).click();
  await expect(form.getByLabel('Key name')).toHaveAttribute('aria-invalid', 'true');
  await expect(form.getByRole('alert')).toBeVisible();
  await expect(page.locator('[data-slot="toast"]')).toHaveCount(0);
  await form.getByLabel('Key name').fill('Retryable key');
  await page.route('**/console/keys', async (route) => {
    if (route.request().method() === 'POST') {
      await route.abort('failed');
      await page.unroute('**/console/keys');
    } else await route.continue();
  });
  await form.getByRole('button', { name: 'Create API key', exact: true }).click();
  const notification = page.locator('[data-slot="toast"]');
  await expect(notification).toBeVisible();
  await expect(form.getByRole('alert')).toHaveCount(0);
  await expect(form.getByLabel('Key name')).toHaveValue('Retryable key');
  await notification.getByRole('button', { name: 'Try again' }).click();
  await expect(
    page.getByRole('dialog', { name: 'Your new key is ready', exact: true }),
  ).toBeVisible();
  await expect(notification).toHaveCount(0);
});
