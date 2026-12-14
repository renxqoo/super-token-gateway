import { test, expect } from './support/auth-fixture';
import { selectKeyModels } from './support/key-model-picker';

test('a created key retains its complete model allowlist after refresh', async ({ page, auth }) => {
  const models = [
    'test/fast',
    'test/fast-v2',
    'test/precise',
    'fixture-model',
    'MiniMax-M3.1-Flash',
    'demo/orion.text-v1',
    'media-fixture/image-v1',
    'media-fixture/video-v1',
    'media-fixture/h3-v1',
    'media-fixture/seedance25-v1',
    'pricing/scroll-1',
    'pricing/scroll-2',
  ];
  await auth.login('/console/keys');
  await page.getByRole('button', { name: 'Create API key', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Create an API key', exact: true });
  await form.getByLabel('Key name', { exact: true }).fill('Compact model list');
  await selectKeyModels(page, models);
  await form.getByRole('button', { name: 'Create API key', exact: true }).click();
  const secret = page.getByRole('dialog', { name: 'Your new key is ready', exact: true });
  await secret.getByRole('button', { name: "I've saved my key", exact: true }).click();
  await page.reload();
  const row = page.locator('tbody tr').filter({ hasText: 'Compact model list' });
  await expect(row).toBeVisible();
  const trigger = row.getByRole('button', { name: 'test/fast +11 more', exact: true });
  await trigger.focus();
  await page.keyboard.press('Enter');
  const panel = page.getByRole('dialog', { name: 'Models (12)', exact: true });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('listitem')).toHaveText(models);
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
});

test('all-model keys retain their masked credential and expiry after refresh without inventing reserved credits', async ({
  page,
  auth,
}) => {
  await auth.login('/console/keys');
  await page.getByRole('button', { name: 'Create API key', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Create an API key', exact: true });
  await form.getByLabel('Key name', { exact: true }).fill('All-model display');
  await form.getByRole('button', { name: 'Custom', exact: true }).click();
  await form.getByLabel('Expires at (optional)', { exact: true }).fill('2030-06-01T12:00');
  await form.getByRole('button', { name: 'Create API key', exact: true }).click();
  const secret = page.getByRole('dialog', { name: 'Your new key is ready', exact: true });
  const credential = (await secret.locator('code').innerText()).trim();
  await secret.getByRole('button', { name: "I've saved my key", exact: true }).click();
  await page.reload();
  const row = page.getByRole('row', { name: /All-model display/ });
  await expect(
    row.getByText(`${credential.slice(0, 7)}**********${credential.slice(-4)}`, { exact: true }),
  ).toBeVisible();
  await expect(row.getByText('All models', { exact: true })).toBeVisible();
  await expect(row.locator('time[datetime^="2030-06-01"]')).toHaveAttribute(
    'datetime',
    /2030-06-01/,
  );
  await expect(row).not.toContainText(credential);
});
