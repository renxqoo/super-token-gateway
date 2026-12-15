import { localizedPath } from '../src/lib/localized-path';
import { expect, test } from './support/browser-fixture';
import { modelName, modelSlug } from './support/content-publication';

const locale = 'en';

function bounds(element: Element) {
  const { top, bottom, left, right } = element.getBoundingClientRect();
  return { top, bottom, left, right };
}

test('desktop footer keeps published social links on the left and About and agreements on the right of the models', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 840 });
  await page.goto('/');
  const footer = page.getByRole('contentinfo');
  const directory = footer.getByRole('navigation', { name: 'Models' });
  const social = footer.getByRole('link', { name: 'GitHub', exact: true });
  const about = footer.getByRole('link', { name: 'About us', exact: true });
  const terms = footer.getByRole('link', { name: 'Terms of Service', exact: true });
  await expect(about).toHaveAttribute('href', '/about');
  await expect(terms).toHaveAttribute('href', '/legal/terms');
  await expect(directory.getByRole('link', { name: 'Text', exact: true })).toBeVisible();
  await expect(social).toBeVisible();
  const [models, media, company, agreement] = await Promise.all(
    [directory, social, about, terms].map((item) => item.evaluate(bounds)),
  );
  expect(media.right).toBeLessThanOrEqual(models.left);
  for (const link of [company, agreement]) expect(link.left).toBeGreaterThanOrEqual(models.right);
  for (const link of [media, company, agreement]) {
    expect(link.top).toBeLessThan(models.bottom);
    expect(link.bottom).toBeGreaterThan(models.top);
  }
});

test('copyright and API address retain their own row below navigation and above the wordmark', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 840 });
  await page.goto('/');
  const footer = page.getByRole('contentinfo');
  const copyright = footer.getByText(/^© \d{4} OneAster\./);
  const endpoint = footer.getByText('api.oneaster.ai/v1', { exact: true });
  await expect(footer.getByRole('link', { name: 'Terms of Service', exact: true })).toBeVisible();
  await expect(footer.getByRole('link', { name: modelName, exact: true })).toBeVisible();
  const lastLink = await footer
    .getByRole('link')
    .evaluateAll((links) => Math.max(...links.map((el) => el.getBoundingClientRect().bottom)));
  const [notice, address, wordmark] = await Promise.all(
    [copyright, endpoint, footer.locator('#footer-wordmark')].map((item) => item.evaluate(bounds)),
  );
  expect(notice.top).toBeGreaterThan(lastLink);
  expect(notice.top).toBeCloseTo(address.top, 0);
  expect(notice.right).toBeLessThan(address.left);
  expect(notice.bottom).toBeLessThan(wordmark.top);
});

test('Arabic footer keeps text to the right of image without horizontal overflow', async ({
  page,
}) => {
  await page.goto('/ar');
  const footer = page.getByRole('contentinfo');
  const text = footer.locator('a[href*="category=text"]');
  const image = footer.locator('a[href*="category=image"]');
  await expect(text).toBeVisible();
  await expect(image).toBeVisible();
  for (const width of [1280, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 840 });
    const first = await text.evaluate((el) => el.getBoundingClientRect().x);
    const second = await image.evaluate((el) => el.getBoundingClientRect().x);
    if (width >= 360) expect(first).toBeGreaterThan(second);
    expect(await footer.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
});

test('all published models are directly visible in four desktop columns and two on mobile', async ({
  page,
}) => {
  await page.goto(localizedPath(locale, '/'));
  const directory = page.getByRole('contentinfo').getByRole('navigation', { name: 'Models' });
  const categories = ['Text', 'Image', 'Video', 'Audio'].map((name) =>
    directory.getByRole('link', { name, exact: true }),
  );
  const links = directory.locator('a[href^="/models/"]');
  await expect(links).toHaveCount(10);
  for (const [width, columns] of [
    [1280, 4],
    [390, 2],
  ]) {
    await page.setViewportSize({ width, height: 840 });
    for (const link of await links.all()) await expect(link).toBeVisible();
    const positions = await Promise.all(
      categories.map((link) =>
        link.evaluate((el) => {
          const { x, y } = el.getBoundingClientRect();
          return { x, y };
        }),
      ),
    );
    expect(new Set(positions.map(({ x }) => x)).size).toBe(columns);
    expect(new Set(positions.map(({ y }) => y)).size).toBe(4 / columns);
    expect(await directory.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
});

test('footer links lead to the published category and the selected model', async ({ page }) => {
  await page.goto(localizedPath(locale, '/'));
  const footer = page.getByRole('contentinfo');
  const directory = footer.getByRole('navigation');

  for (const [label, category, name, slug] of [
    ['Text', 'text', modelName, modelSlug],
    ['Image', 'image', 'Image task fixture', 'media-image-v1'],
  ]) {
    await expect(directory.getByRole('link', { name: label, exact: true })).toHaveAttribute(
      'href',
      localizedPath(locale, `/models?category=${category}`),
    );
    await expect(directory.getByRole('link', { name, exact: true })).toHaveAttribute(
      'href',
      localizedPath(locale, `/models/${slug}`),
    );
  }
  await directory.getByRole('link', { name: 'Text', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(localizedPath(locale, `/models\\?category=text$`)));
  await page.getByRole('contentinfo').getByRole('link', { name: modelName, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(localizedPath(locale, `/models/${modelSlug}$`)));
  await expect(page.getByRole('heading', { name: modelName, level: 1 })).toBeVisible();
  await expect(page.getByRole('contentinfo').getByRole('navigation')).toBeVisible();
});

test('footer OneAster wordmark slides up and fades in when the footer enters the viewport', async ({
  page,
}) => {
  await page.goto(localizedPath(locale, '/'));
  const wordmark = page.locator('#footer-wordmark');
  await expect(wordmark).toHaveText('OneAster');
  await expect(wordmark).toHaveAttribute('data-revealed', 'false');

  const initialState = await wordmark.evaluate((element) => {
    const started: string[] = [];
    element.setAttribute('data-started-transitions', '');
    element.addEventListener('transitionstart', (event) => {
      if (event instanceof TransitionEvent) {
        started.push(event.propertyName);
        element.setAttribute('data-started-transitions', started.join(','));
      }
    });
    const style = window.getComputedStyle(element);
    return {
      opacity: Number.parseFloat(style.opacity),
      translate: style.translate,
      transitionProperty: style.transitionProperty,
    };
  });

  expect(initialState.opacity).toBe(0);
  expect(initialState.translate).not.toBe('none');
  expect(initialState.translate).not.toBe('0px');
  expect(initialState.transitionProperty).toContain('translate');
  expect(initialState.transitionProperty).toContain('opacity');

  await page.evaluate(() =>
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }),
  );
  await expect(wordmark).toHaveAttribute('data-revealed', 'true');

  await expect
    .poll(() =>
      wordmark.evaluate((element) => {
        const raw = element.getAttribute('data-started-transitions') ?? '';
        return [...new Set(raw.split(',').filter(Boolean))].toSorted();
      }),
    )
    .toEqual(['opacity', 'translate']);

  const settledState = await wordmark.evaluate(async (element) => {
    await Promise.all(element.getAnimations().map((animation) => animation.finished));
    const style = window.getComputedStyle(element);
    return {
      opacity: Number.parseFloat(style.opacity),
      translate: style.translate,
      transitionDuration: style.transitionDuration,
    };
  });

  expect(settledState.opacity).toBe(1);
  expect(settledState.translate).toMatch(/^0px(?:\s+0px)?$/);
  expect(settledState.transitionDuration).toContain('0.9s');

  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await expect(wordmark).toHaveAttribute('data-revealed', 'false');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  const reducedMotionState = await wordmark.evaluate((element) => {
    const style = window.getComputedStyle(element);
    return {
      opacity: Number.parseFloat(style.opacity),
      translate: style.translate,
      transitionProperty: style.transitionProperty,
    };
  });
  expect(reducedMotionState.opacity).toBe(1);
  expect(reducedMotionState.translate).toMatch(/^0px(?:\s+0px)?$/);
  expect(reducedMotionState.transitionProperty).toBe('none');
});
