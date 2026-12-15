import { expect, test } from './support/auth-fixture';
import { modelSlug, modelSummary } from './support/content-publication';

test('switching the model language refreshes metadata while retaining the selected pricing panel', async ({
  page,
  auth,
}) => {
  await auth.login(`/models/${modelSlug}#pricing`);
  await expect(page.locator('#pricing').getByRole('table')).toBeVisible();
  await expect(page.getByLabel('Input tokens', { exact: true })).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('zh');
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await expect(page.locator('meta[name=description]')).toHaveAttribute('content', modelSummary.zh);
  await expect(page).toHaveURL((url) => url.hash === '#pricing');
  await expect(page.locator('#pricing').getByRole('table')).toBeVisible();
  await expect(page.getByLabel('输入 tokens', { exact: true })).toHaveCount(0);
  await page.goto(new URL('#studio', page.url()).href);
  await expect(
    page.locator('#studio').getByRole('textbox', { name: '消息', exact: true }),
  ).toBeVisible();
});
