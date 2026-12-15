import { test, expect } from './support/auth-fixture';

test('inline select all follows search results and keeps other selections when toggled with the keyboard', async ({
  page,
  auth,
}) => {
  await auth.login('/console/keys');
  await page.getByRole('button', { name: 'Create API key', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Create an API key', exact: true });
  await form.getByLabel('Key name').fill('Select all project');
  await form.getByRole('button', { name: 'Specific models', exact: true }).click();
  const search = form.getByRole('searchbox', { name: 'Search model IDs' });
  const selectAll = form.getByRole('checkbox', { name: 'Select all', exact: true });
  await form.getByRole('checkbox', { name: 'test/precise', exact: true }).check();
  await expect(selectAll).toHaveJSProperty('indeterminate', true);
  await search.fill('TEST/FAST');
  await selectAll.focus();
  await page.keyboard.press('Space');
  await expect(selectAll).toBeChecked();
  await expect(form.getByRole('checkbox', { name: 'test/fast', exact: true })).toBeChecked();
  await expect(form.getByRole('checkbox', { name: 'test/fast-v2', exact: true })).toBeChecked();
  await expect(form.getByText('3 selected', { exact: false })).toBeVisible();
  await form.getByRole('checkbox', { name: 'test/fast', exact: true }).uncheck();
  await expect(selectAll).toHaveJSProperty('indeterminate', true);
  await selectAll.check();
  await expect(form.getByText('3 selected', { exact: false })).toBeVisible();
  await selectAll.uncheck();
  await expect(form.getByText('1 selected', { exact: false })).toBeVisible();
  await search.fill('fixture-unavailable');
  await expect(selectAll).toBeDisabled();
  await search.fill('no-matching-model');
  await expect(selectAll).toBeDisabled();
  await expect(form.getByText('No matching models.', { exact: true })).toBeVisible();
  await search.fill('test/fast');
  await selectAll.check();
  await form.getByRole('button', { name: 'Create API key', exact: true }).click();
  const secret = page.getByRole('dialog', { name: 'Your new key is ready', exact: true });
  await secret.getByRole('button', { name: "I've saved my key", exact: true }).click();
  const row = page.getByRole('row', { name: /Select all project/ });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'test/precise +2 more', exact: true }).click();
  const models = page.getByRole('dialog', { name: 'Models (3)', exact: true });
  await expect(models.getByRole('listitem')).toHaveText([
    'test/precise',
    'test/fast',
    'test/fast-v2',
  ]);
});
