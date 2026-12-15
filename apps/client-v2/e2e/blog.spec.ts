import { expect, test } from './support/browser-fixture';
import {
  BLOG_E2E_LONG_MODEL_ID,
  BLOG_E2E_PREVIEW_GRANT,
  BLOG_E2E_TAG_RELEASES,
} from '../scripts/content-e2e/blog-fixture';

test.describe.configure({ mode: 'serial' });

test.afterEach(async ({ request }) => {
  expect((await request.post('/__content-control', { data: { reset: true } })).ok()).toBe(true);
});

test('blog list renders featured first row, tag filters, search, Load More, and omits Sponsored badges', async ({
  page,
}) => {
  const response = await page.goto('/blog');
  expect(response?.status()).toBe(200);
  await expect(page.getByRole('heading', { level: 1, name: 'Blog & Product Notes' })).toBeVisible();
  await expect(page.locator('main')).not.toContainText(/sponsored/i);
  await expect(page.locator('[data-featured-lead="true"]')).toHaveCount(1);
  await expect(page.locator('article')).toHaveCount(12);

  await page.getByRole('button', { name: 'Load more' }).click();
  await expect(page.locator('article')).toHaveCount(13);
  await expect(page.getByRole('button', { name: 'Load more' })).toHaveCount(0);

  await page.getByRole('button', { name: /Releases/i }).click();
  await expect(page).toHaveURL(new RegExp(`tag=${BLOG_E2E_TAG_RELEASES}`));
  await expect(page.getByRole('button', { name: /Guides/i })).toBeVisible();
  await expect(page.getByRole('button', { name: /Releases/i })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('article')).toHaveCount(6);

  await page.getByRole('button', { name: 'All' }).click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/blog$/);

  await page.keyboard.press('/');
  const search = page.getByRole('searchbox', { name: 'Search articles' });
  await expect(search).toBeVisible();
  await search.fill('Unified Model Routing');
  await search.press('Enter');
  await expect(page).toHaveURL(/q=Unified\+Model\+Routing|q=Unified%20Model%20Routing/);
  await expect(page.locator('article')).toHaveCount(1);
  await expect(page.getByRole('button', { name: /Releases/i })).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'Unified Model Routing Architecture' }),
  ).toBeVisible();
});

test('blog detail renders breadcrumb, tags, TOC, CTA button, code copy, image lightbox, and related articles without author/hero/share', async ({
  page,
}) => {
  const response = await page.goto('/blog/oneaster-routing-guide');
  expect(response?.status()).toBe(200);

  const breadcrumb = page.getByRole('navigation', { name: 'Breadcrumb' });
  await expect(breadcrumb).toContainText('Blog');

  await expect(
    page.getByRole('heading', { level: 1, name: 'Unified Model Routing Architecture' }),
  ).toBeVisible();
  await expect(page.locator('main header img')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(/share:/i);

  const desktopToc = page.locator('aside nav[aria-label="On this page"]');
  await expect(desktopToc).toBeVisible();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await desktopToc.getByRole('link', { name: 'Deployment Checklist' }).click();
  await expect(page).toHaveURL(/#section-2$/);
  await expect(page.locator('#section-2')).toBeInViewport();
  const stickyTop = (await desktopToc.boundingBox())?.y;
  expect(stickyTop).toBeGreaterThan(0);
  await page.evaluate(() => window.scrollBy(0, 500));
  await expect.poll(async () => (await desktopToc.boundingBox())?.y).toBe(stickyTop);
  await expect(desktopToc.getByRole('link', { name: 'Deployment Checklist' })).toHaveAttribute(
    'aria-current',
    'location',
  );

  await expect(page.getByRole('link', { name: 'Explore Models' })).toHaveAttribute(
    'href',
    '/models',
  );

  await page
    .getByRole('button', { name: 'Open image preview: Routing latency benchmark chart' })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Image preview' });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  await expect(page.getByRole('heading', { level: 2, name: 'Continue reading' })).toBeVisible();
  await expect(page.locator('section[aria-labelledby="blog-related-heading"] article')).toHaveCount(
    3,
  );
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    'href',
    /\/blog\/oneaster-routing-guide$/,
  );
  await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(1);
});

test('article price blocks render model detail quotes in CMS order and keep independent model statuses', async ({
  page,
}) => {
  const response = await page.goto('/blog/editorial-post-2');
  expect(response?.status()).toBe(200);
  const lists = page.getByRole('list', { name: 'Model pricing' });
  await expect(lists).toHaveCount(2);
  const list = lists.first();
  const models = list.getByRole('listitem');
  await expect(list.getByRole('heading')).toHaveText([
    'runway',
    'gpt-6-sol',
    'nano-banana-pro',
    BLOG_E2E_LONG_MODEL_ID,
    'article/failed-price',
    'article/unconfirmed-video',
  ]);
  const video = models.nth(0).getByRole('table');
  await expect(video.getByRole('rowheader')).toHaveText(['720p', '1080p']);
  const firstRate = video.getByRole('row', { name: /720p/ });
  await expect(firstRate).toContainText('0.4001 credits / seconds');
  await models.nth(0).getByRole('button', { name: 'USD' }).click();
  await expect(firstRate).toContainText(/\$0\.004001.*USD \/ seconds/);
  const textModel = models.nth(1).getByRole('table');
  await expect(textModel.getByRole('columnheader')).toHaveText([
    'Specifications',
    'Price',
    'Market price',
    'Discount',
  ]);
  const input = textModel.getByRole('row', { name: /≤ 272,000.*Input/ });
  await expect(input).toContainText(/90 credits \/ 1M tokens.*200 credits \/ 1M tokens.*55%/);
  await models.nth(1).getByRole('button', { name: 'USD' }).click();
  await expect(input).toContainText(/\$0\.90.*USD \/ 1M tokens.*\$2\.00.*55%/);
  await expect(textModel.getByRole('row', { name: /> 272,000.*Output/ })).toContainText('$6.75');
  await expect(models.nth(2).getByRole('table')).toContainText('0.4001 credits / image');
  await models.nth(2).getByRole('button', { name: 'USD' }).click();
  await expect(models.nth(2).getByRole('table')).toContainText(/\$0\.004001.*USD \/ image/);
  await expect(models.nth(3)).toContainText('No public price');
  await expect(models.nth(4)).toContainText('Price temporarily unavailable');
  await expect(lists.last().getByRole('heading')).toHaveText(['nano-banana-pro']);
  await expect(page.getByText('This article component is not supported yet.')).toHaveCount(0);
});

test('mobile article prices keep missing IDs distinct from unconfirmed video and within the viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 780 });
  await page.goto('/blog/editorial-post-2');
  const models = page.getByRole('list', { name: 'Model pricing' }).first().getByRole('listitem');
  const missing = models.filter({
    has: page.getByRole('heading', { name: BLOG_E2E_LONG_MODEL_ID }),
  });
  await expect(missing).toContainText('No public price');
  const pageOverflows = await page.evaluate(
    () => document.documentElement.scrollWidth > innerWidth,
  );
  expect(pageOverflows).toBe(false);
  const unconfirmed = models.filter({
    has: page.getByRole('heading', { name: 'article/unconfirmed-video' }),
  });
  await expect(unconfirmed).toContainText('Price temporarily unavailable');
});

test('blog draft preview entry redirects with private cookie and exit returns 404 for unpublished post', async ({
  page,
}) => {
  const direct = await page.goto('/blog/draft-blog-preview');
  expect(direct?.status()).toBe(404);

  const previewUrl = `/api/content-preview/blog?slug=draft-blog-preview&locale=en&grant=${BLOG_E2E_PREVIEW_GRANT}`;
  const preview = await page.goto(previewUrl);
  expect(preview?.status()).toBe(200);
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/blog\/draft-blog-preview$/);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Unpublished Draft Article Preview' }),
  ).toBeVisible();
  const pricing = page.getByRole('list', { name: 'Model pricing' });
  await expect(pricing.getByRole('heading')).toHaveText('nano-banana-pro');
  await expect(pricing.getByRole('table')).toContainText('0.4001 credits / image');
  await pricing.getByRole('button', { name: 'USD' }).click();
  await expect(pricing.getByRole('table')).toContainText('$0.004001');
  await expect(page.getByText('This article component has invalid settings.')).toBeVisible();
  await expect(page.getByText('This article component is not supported yet.')).toBeVisible();
  await expect(page.locator('meta[name="robots"]').first()).toHaveAttribute(
    'content',
    'noindex, nofollow',
  );

  await page.getByRole('button', { name: /exit preview/i }).click();
  await page.waitForLoadState('networkidle');
  const afterExit = await page.goto('/blog/draft-blog-preview');
  expect(afterExit?.status()).toBe(404);
});

test('blog language switch preserves article identity across translated slugs and otherwise opens the target list', async ({
  page,
}) => {
  for (const [slug, targetPath, heading] of [
    [
      'oneaster-routing-guide',
      '/zh/blog/%E8%B7%AF%E7%94%B1%E5%AE%9E%E8%B7%B5',
      'OneAster 多模型路由实践',
    ],
    ['editorial-post-3', '/zh/blog', '博客与产品动态'],
  ]) {
    await page.goto(`/blog/${slug}`);
    await page.getByRole('combobox', { name: 'Language', exact: true }).first().selectOption('zh');
    await expect(page).toHaveURL((url) => url.pathname === targetPath);
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
  }
});

test('closing a blog preview reloads the public page when its browser cookie already expired', async ({
  page,
  context,
}) => {
  await page.goto(
    `/api/content-preview/blog?slug=draft-blog-preview&locale=en&grant=${BLOG_E2E_PREVIEW_GRANT}`,
  );
  const draftTitle = page.getByRole('heading', { name: 'Unpublished Draft Article Preview' });
  await expect(draftTitle).toBeVisible();
  await context.clearCookies({ name: 'oneaster.content-preview' });
  const reloaded = page.waitForResponse(
    (response) =>
      response.request().isNavigationRequest() &&
      new URL(response.url()).pathname === '/blog/draft-blog-preview',
  );
  await page.getByRole('button', { name: /exit preview/i }).click();
  expect((await reloaded).status()).toBe(404);
  await expect(draftTitle).toHaveCount(0);
});

test('blog supports mobile collapsible TOC, RTL Arabic layout without horizontal overflow, and explicit unavailable state', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileDetail = await page.goto('/blog/oneaster-routing-guide');
  expect(mobileDetail?.status()).toBe(200);
  await expect(page.locator('details > summary', { hasText: 'On this page' })).toBeVisible();
  const mobileOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(mobileOverflow).toBe(false);

  const rtlList = await page.goto('/ar/blog');
  expect(rtlList?.status()).toBe(200);
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(
    page.getByRole('heading', { level: 1, name: 'المدونة وملاحظات المنتج' }),
  ).toBeVisible();
  const rtlOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(rtlOverflow).toBe(false);

  expect((await request.post('/__content-control', { data: { blogUnavailable: true } })).ok()).toBe(
    true,
  );
  const unavailable = await page.goto('/blog');
  expect(unavailable?.status()).toBe(200);
  await expect(page.locator('article')).toHaveCount(0);
});
