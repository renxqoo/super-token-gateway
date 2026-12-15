import { expect, test } from './support/browser-fixture';

test.describe.configure({ mode: 'serial' });
test.afterEach(async ({ request }) => {
  expect((await request.post('/__content-control', { data: { reset: true } })).ok()).toBe(true);
});

test('published social channels expose their destinations and safe external link policy', async ({
  page,
  request,
}) => {
  const response = await request.get('/');
  expect(response.status()).toBe(200);
  expect(await response.text()).toContain('https://community.example.test/community');
  await page.goto('/');
  const footer = page.getByRole('contentinfo');
  for (const name of ['GitHub', 'Discord', 'X', 'Community']) {
    const link = footer.getByRole('link', { name, exact: true });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute(
      'href',
      `https://community.example.test/${name.toLowerCase()}`,
    );
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    await link.focus();
    await expect(link).toBeFocused();
  }
});

test('empty social links retain the existing page and footer', async ({ page, request }) => {
  expect(
    (await request.post('/__content-control', { data: { socialLinksEmpty: true } })).ok(),
  ).toBe(true);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const footer = page.getByRole('contentinfo');
  await expect(footer.getByRole('link', { name: 'Community', exact: true })).toHaveCount(0);
  await expect(footer.getByRole('navigation')).toBeVisible();
});

test('regression: malformed site channels hide the optional slot without replacing the public page', async ({
  page,
  request,
}) => {
  expect(
    (await request.post('/__content-control', { data: { socialLinksMalformed: true } })).ok(),
  ).toBe(true);
  await page.goto('/models');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const footer = page.getByRole('contentinfo');
  await expect(footer).toBeVisible();
  await expect(footer.getByRole('link', { name: 'Community', exact: true })).toHaveCount(0);
  await expect(footer.getByRole('navigation')).toBeVisible();
  await expect(footer.getByRole('link', { name: 'Terms of Service', exact: true })).toBeVisible();
});

test('the footer still returns users to the top when the publication contains many social links', async ({
  page,
  request,
}) => {
  expect(
    (await request.post('/__content-control', { data: { socialLinksExpanded: true } })).ok(),
  ).toBe(true);
  await page.setViewportSize({ width: 390, height: 1000 });
  await page.goto('/');
  const footer = page.getByRole('contentinfo');
  const channels = footer.locator('a[href^="https://community.example.test/"][target="_blank"]');
  await expect(channels).toHaveCount(20);
  await page.evaluate(() =>
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }),
  );
  const button = page.getByRole('button', { name: 'Back to top', exact: true });
  await button.click();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
});
