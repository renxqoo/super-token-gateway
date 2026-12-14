import { expect, test } from './support/browser-fixture';
import { modelName, modelSlug } from './support/content-publication';

test('SSR delivers filtered published models without JavaScript', async ({
  browser,
  baseURL,
  watchStylesheets,
}) => {
  if (!baseURL) throw new Error('Test base URL is required');
  const context = await browser.newContext({ javaScriptEnabled: false, ignoreHTTPSErrors: false });
  watchStylesheets(context);
  try {
    await context.addCookies([{ name: 'oneaster.locale', value: 'zh', url: baseURL }]);
    const page = await context.newPage();
    await page.goto(`${baseURL}/zh/models?task=chat&input=text&output=text`);
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
    await expect(page.getByRole('navigation', { name: '主导航', exact: true })).toBeVisible();
    await expect(
      page.getByRole('banner').getByRole('link', { name: 'OneAster 首页', exact: true }),
    ).toBeVisible();
    const models = page.getByRole('main').getByRole('list', { name: '模型列表', exact: true });
    await expect(models.getByRole('listitem')).toHaveCount(3);
    for (const name of [modelName, 'Local Demo Orion', 'GPT-6 Sol'])
      await expect(models.getByRole('heading', { name, exact: true })).toBeVisible();
  } finally {
    await context.close();
  }
});

test('parallel SSR requests cannot share locale, page or model state', async ({
  browser,
  baseURL,
  watchStylesheets,
}) => {
  if (!baseURL) throw new Error('Test base URL is required');
  const contexts = await Promise.all([
    browser.newContext({ javaScriptEnabled: false, ignoreHTTPSErrors: false }),
    browser.newContext({ javaScriptEnabled: false, ignoreHTTPSErrors: false }),
  ]);
  contexts.forEach(watchStylesheets);
  try {
    const [first, second] = await Promise.all(contexts.map((context) => context.newPage()));
    await Promise.all([
      first.goto(`${baseURL}/zh/models?limit=1&page=1`),
      second.goto(`${baseURL}/models?limit=1&page=2`),
    ]);
    await expect(first.locator('html')).toHaveAttribute('lang', 'zh-CN');
    await expect(second.locator('html')).toHaveAttribute('lang', 'en');
    await expect(first.getByRole('main').getByRole('listitem')).toHaveCount(1);
    await expect(second.getByRole('main').getByRole('listitem')).toHaveCount(1);
    await expect(first.locator(`a[href*="/models/${modelSlug}"]`).first()).toBeVisible();
    await expect(
      second.getByRole('heading', { name: 'Local Demo Orion', exact: true }),
    ).toBeVisible();
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
