import { readFileSync } from 'node:fs';
import type { Locator, Page } from '@playwright/test';
import { test, expect } from './support/auth-fixture';

async function clickVisibleTab(page: Page, tab: Locator) {
  await expect(tab).toBeInViewport({ ratio: 1 });
  const bounds = await tab.boundingBox();
  if (!bounds) throw new Error('Missing visible tab');
  await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await expect(tab).toHaveAttribute('aria-selected', 'true');
}

function generation(index: number, kind = 'image') {
  const id = `saved_${index}`;
  return {
    id,
    request_id: id,
    model: kind === 'video' ? 'runway' : 'nano-banana-pro',
    kind,
    source: 'playground',
    operation: kind === 'video' ? 'video.text-to-video' : 'image.generate',
    status: 'succeeded',
    created_at: 1_800_000_000 + index,
    updated_at: 1_800_000_005 + index,
    task_id: null,
    prompt_excerpt: `Saved creation ${index}: a detailed landscape beneath a silver moon`,
    input_available: true,
    artifacts: [],
    failure: null,
  };
}

for (const viewport of [
  { width: 2560, height: 1440 },
  { width: 1280, height: 720 },
  { width: 390, height: 844 },
]) {
  test(`gallery and My creations retain separate browsing positions and the left draft at ${viewport.width}px`, async ({
    page,
    auth,
  }) => {
    await page.setViewportSize(viewport);
    let reads = 0;
    await page.route('**/api/playground/generations?**', async (route) => {
      reads++;
      const more = new URL(route.request().url()).searchParams.has('cursor');
      await route.fulfill({
        json: {
          items: Array.from({ length: more ? 6 : 18 }, (_, index) =>
            generation(index + (more ? 18 : 0)),
          ),
          next_cursor: more ? null : 'older-page',
        },
      });
    });
    await auth.login('/create?model=media-image-v1&kind=image');
    const studio = page.locator('#studio');
    const prompt = studio.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('My private draft stays while I browse');
    const galleryTab = studio.getByRole('tab', { name: 'Artworks', exact: true });
    const historyTab = studio.getByRole('tab', { name: 'My creations', exact: true });
    const content = studio.getByRole('region', { name: 'Image creation', exact: true });
    const desktop = viewport.width >= 1024;
    await galleryTab.scrollIntoViewIfNeeded();
    await expect(
      studio.getByRole('img', { name: 'Published creation artwork' }).first(),
    ).toBeVisible();
    const previous = await galleryTab.boundingBox();
    if (!previous) throw new Error('Missing gallery tab');
    if (desktop) {
      await content.evaluate((element) => {
        element.scrollTop = 270;
      });
    } else {
      await page.evaluate(() => window.scrollBy({ top: 270, behavior: 'instant' }));
    }
    const galleryPosition = desktop
      ? await content.evaluate((element) => element.scrollTop)
      : await page.evaluate(() => window.scrollY);
    await expect(galleryTab).toBeInViewport();
    await historyTab.click();
    await expect(studio.getByText(/^Saved creation 0:/)).toBeVisible();
    await studio.getByRole('button', { name: 'Load more', exact: true }).click();
    await expect(studio.getByText(/^Saved creation 23:/)).toBeVisible();
    if (desktop) {
      await content.evaluate((element) => {
        element.scrollTop = 150;
      });
    } else {
      await historyTab.scrollIntoViewIfNeeded();
      await page.evaluate(() => window.scrollBy({ top: 150, behavior: 'instant' }));
    }
    const historyPosition = desktop
      ? await content.evaluate((element) => element.scrollTop)
      : await page.evaluate(() => window.scrollY);
    await expect(historyTab).toBeInViewport();
    await clickVisibleTab(page, galleryTab);
    await expect
      .poll(async () =>
        desktop
          ? content.evaluate((element) => element.scrollTop)
          : page.evaluate(() => window.scrollY),
      )
      .toBe(galleryPosition);
    await clickVisibleTab(page, historyTab);
    await expect
      .poll(async () =>
        desktop
          ? content.evaluate((element) => element.scrollTop)
          : page.evaluate(() => window.scrollY),
      )
      .toBe(historyPosition);
    await expect(studio.getByText(/^Saved creation 23:/)).toHaveCount(1);
    expect(reads).toBe(2);
    await expect(prompt).toHaveValue('My private draft stays while I browse');
    await prompt.fill('Edited while viewing My creations');
    await expect(historyTab).toHaveAttribute('aria-selected', 'true');
    await page.screenshot({
      path: `output/creation-view-switch-${viewport.width}.png`,
      fullPage: true,
    });
  });
}

test('a playing history video pauses when its retained panel is hidden', async ({ page, auth }) => {
  await page.route('**/api/playground/generations?**', async (route) => {
    const query = new URL(route.request().url()).searchParams;
    query.delete('limit');
    await route.fulfill({
      json: {
        items: [
          {
            ...generation(0, 'video'),
            artifacts: [
              {
                key: 'video',
                type: 'video',
                mime_type: 'video/mp4',
                content_url: `/api/playground/generations/saved_0/assets/video/content?${query}`,
                availability: 'available',
                expires_at: null,
              },
            ],
          },
        ],
        next_cursor: null,
      },
    });
  });
  await page.route('**/api/playground/generations/saved_0/assets/video/content?**', (route) =>
    route.fulfill({
      contentType: 'video/mp4',
      body: readFileSync('public/assets/model-pages/pottery-camera-study.mp4'),
    }),
  );
  await auth.login('/create?model=media-video-v1&kind=video');
  const studio = page.locator('#studio');
  await studio.getByRole('tab', { name: 'My creations', exact: true }).click();
  const video = studio
    .getByRole('tabpanel', { name: 'My creations', exact: true })
    .locator('video');
  await expect(video).toBeVisible();
  await video.evaluate(async (element) => {
    if (!(element instanceof HTMLVideoElement)) throw new Error('Missing history video');
    element.muted = true;
    await element.play();
  });
  await expect
    .poll(() => video.evaluate((element) => element instanceof HTMLVideoElement && element.paused))
    .toBe(false);
  const playing = await video.elementHandle();
  if (!playing) throw new Error('Missing playing history video');
  await studio.getByRole('tab', { name: 'Artworks', exact: true }).click();
  await expect(video).toBeHidden();
  await expect
    .poll(() =>
      playing.evaluate((element) => element instanceof HTMLVideoElement && element.paused),
    )
    .toBe(true);
});
