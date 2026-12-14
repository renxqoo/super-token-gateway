import { expect, test } from './support/browser-fixture';
import { signInForTest } from './support/login-auth-test-user';

test('the mobile console opens the documentation for its active language', async ({ page }) => {
  const href = 'https://docs.oneaster.ai/cn';
  await page.setViewportSize({ width: 390, height: 900 });
  await signInForTest(page, '/zh/console/keys');
  await page.route(href, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>Documentation destination</title>' }),
  );
  await page.getByRole('banner').getByRole('button', { name: '打开工作空间菜单' }).click();
  await page.getByRole('dialog').getByRole('link', { name: '开发文档' }).click();
  await expect(page).toHaveURL(href);
});
