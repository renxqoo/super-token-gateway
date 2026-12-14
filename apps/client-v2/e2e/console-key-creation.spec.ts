import { test, expect } from './support/auth-fixture';

test('numeric budgets, presets and inline searchable model selection preserve form values and persist edits', async ({
  page,
  auth,
}) => {
  await auth.login('/console/keys');
  await page.getByRole('button', { name: 'Create API key', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Create an API key', exact: true });
  const budget = form.getByLabel('Total budget (CREDITS)', { exact: true });
  await form.getByLabel('Key name').fill('Picker project');
  await budget.fill('12abc');
  await expect(budget).toHaveValue('100');
  await expect(form.locator('#core-key-budget-error')).toBeVisible();
  await budget.fill('100.12345');
  await expect(budget).toHaveValue('100');
  await budget.fill('0.0001');
  await form.getByRole('button', { name: 'Specific models', exact: true }).click();
  const search = form.getByRole('searchbox', { name: 'Search model IDs' });
  await search.fill('fixture-unavailable');
  await expect(
    form.getByRole('checkbox', { name: 'fixture-unavailable', exact: true }),
  ).toHaveCount(0);
  await search.fill('test/fast');
  await form.getByRole('checkbox', { name: 'test/fast', exact: true }).check();
  await search.fill('test/precise');
  await form.getByRole('checkbox', { name: 'test/precise', exact: true }).check();
  await search.fill('');
  await expect(form.getByRole('checkbox', { name: 'Select all', exact: true })).toHaveJSProperty(
    'indeterminate',
    true,
  );
  await expect(form.getByRole('checkbox', { name: 'test/fast-v2', exact: true })).toBeVisible();
  await expect(form.getByLabel('Key name')).toHaveValue('Picker project');
  await expect(budget).toHaveValue('0.0001');
  await expect(form.getByRole('button', { name: 'Remove test/fast', exact: true })).toBeVisible();
  await form.getByRole('button', { name: 'Create API key', exact: true }).click();
  const secret = page.getByRole('dialog', { name: 'Your new key is ready', exact: true });
  await expect(secret).toBeVisible();
  await secret.getByRole('button', { name: "I've saved my key", exact: true }).click();
  const row = page.getByRole('row', { name: /Picker project/ });
  await expect(row.getByText('test/fast', { exact: true })).toBeVisible();
  await expect(row.getByText('test/precise', { exact: true })).toHaveCount(0);
  await expect(row).toContainText('0.0001 Credits');
  await row.getByRole('button', { name: 'test/fast +1 more', exact: true }).click();
  const models = page.getByRole('dialog', { name: 'Models (2)', exact: true });
  await expect(models.getByText('test/fast', { exact: true })).toBeVisible();
  await expect(models.getByText('test/precise', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');

  await row.getByRole('button', { name: 'Edit Picker project', exact: true }).click();
  const editDialog = page.getByRole('dialog', { name: 'Edit API key', exact: true });
  await editDialog.getByLabel('Key name').fill('Picker project updated');
  await editDialog.getByRole('button', { name: '$10', exact: true }).click();
  await editDialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page.getByText('API key updated', { exact: true })).toBeVisible();
  await page.reload();
  const updatedRow = page.getByRole('row', { name: /Picker project updated/ });
  await expect(updatedRow).toBeVisible();
  await expect(updatedRow).toContainText('1,000.0000 Credits');
});
