import type { Page } from '@playwright/test';
import { expect, test } from './support/browser-fixture';
import { modelSlug } from './support/content-publication';

async function navigation(page: Page, path: string) {
  await page.goto(path);
  const header = page.getByRole('banner');
  await expect(header).toHaveCount(1);
  const brand = header.getByRole('link', { name: 'OneAster home', exact: true });
  await expect(brand).toBeInViewport({ ratio: 1 });
  await expect(header.getByRole('button', { name: 'Search', exact: true })).toBeInViewport();
  await page.evaluate(() => document.fonts.ready);
  return header.evaluate((element) => {
    const style = getComputedStyle(element);
    const bounds = element.getBoundingClientRect();
    return {
      width: bounds.width,
      height: bounds.height,
      position: style.position,
      top: style.top,
      background: style.backgroundColor,
      border: style.boxShadow,
      links: Array.from(element.querySelectorAll('a'), (link) => link.getAttribute('href')),
      controls: Array.from(element.querySelectorAll('a,button,select'))
        .filter((control) => control.getBoundingClientRect().width)
        .map((control) => {
          const box = control.getBoundingClientRect();
          const appearance = getComputedStyle(control);
          return [
            box.x,
            box.y - bounds.top,
            box.width,
            box.height,
            appearance.borderRadius,
            appearance.backgroundColor,
          ];
        }),
    };
  });
}

for (const width of [1440, 375]) {
  for (const path of [
    `/models/${modelSlug}`,
    '/creative-hub',
    '/cli-mcp',
    '/studio?kind=image&model=media-image-v1',
    '/login',
    '/register',
  ]) {
    test(`${path} keeps the same single full-width navigation as home at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      const home = await navigation(page, '/');
      expect(home).toMatchObject({
        width,
        height: 64,
        top: '0px',
        position: 'sticky',
        background: 'rgb(255, 255, 255)',
      });
      expect(await navigation(page, path)).toEqual(home);
      if (path.startsWith('/models/') && width >= 1024) {
        const active = page.getByRole('banner').locator('nav a[aria-current="page"]');
        await expect(active).toHaveAttribute('href', '/models');
        await expect(active).toHaveCSS('line-height', '64px');
      }
      if (width < 1024) {
        const toggle = page.getByRole('banner').getByRole('button', { name: 'Open navigation' });
        await toggle.click();
        await expect(page.getByRole('dialog').locator('a[href="/models"]')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(toggle).toBeFocused();
      }
    });
  }
}
