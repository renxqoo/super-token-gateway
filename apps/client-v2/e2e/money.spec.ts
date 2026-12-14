import { selectKeyModels } from './support/key-model-picker';
import { signInForTest } from './support/login-auth-test-user';
import { expect, test } from './support/browser-fixture';
import consoleEn from '../src/modules/console/messages/en.json';

test.beforeEach(async ({ page }) => {
  await signInForTest(page);
});

test('Credits budget input preserves and displays four decimals and rejects foreign separators', async ({
  page,
}) => {
  await page.goto('/console/keys');
  const keys = consoleEn.keyPage;
  await page.getByRole('button', { name: keys.create, exact: true }).click();
  const form = page.getByRole('dialog', { name: keys.createTitle, exact: true });
  await form.getByLabel(keys.nameLabel).fill('Precise budget');
  await selectKeyModels(page, ['test/fast']);
  await form.getByLabel(keys.liveBudgetLabel).fill('1,5001');
  await form.getByRole('button', { name: keys.create, exact: true }).click();
  await expect(form.locator('#core-key-budget-error')).toBeVisible();
  await expect(form.getByLabel(keys.liveBudgetLabel)).toHaveValue('100');
  await expect(page.getByRole('dialog', { name: keys.secretTitle })).toHaveCount(0);
  await form.getByLabel(keys.liveBudgetLabel).fill('1.5001');
  await form.getByRole('button', { name: keys.create, exact: true }).click();
  await page
    .getByRole('dialog', { name: keys.secretTitle })
    .getByRole('button', { name: keys.done })
    .click();
  const row = page.getByRole('row', { name: /Precise budget/ });
  await expect(row).toContainText('1.5001 Credits');
  await page.reload();
  await expect(row).toContainText('1.5001 Credits');
});
