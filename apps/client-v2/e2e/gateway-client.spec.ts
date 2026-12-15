import { test, expect } from './support/auth-fixture';

test('Core rejects a key budget above the wallet without persisting a key', async ({
  page,
  auth,
}) => {
  await auth.login('/console/keys');
  await page.getByRole('button', { name: 'Create API key', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Create an API key', exact: true });
  await form.getByLabel('Key name', { exact: true }).fill('Native over balance');
  const budget = form.getByLabel('Total budget (CREDITS)', { exact: true });
  await budget.fill('124');
  await form.getByRole('button', { name: 'Create API key', exact: true }).click();
  await expect(page.locator('[data-slot="toast"][data-type="error"]')).toBeVisible();
  await expect(budget).toHaveValue('124');
  await expect(page.getByRole('dialog', { name: 'Your new key is ready' })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('table')).toBeVisible();
  await expect(page.getByRole('row', { name: /Native over balance/ })).toHaveCount(0);
});
