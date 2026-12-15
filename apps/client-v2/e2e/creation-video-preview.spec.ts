import { test, expect } from './support/auth-fixture';

test('Escape closes a video preview with the native playback control focused', async ({ page }) => {
  await page.goto('/create?model=media-video-v1&kind=video');
  const card = page.getByRole('button', { name: 'Published camera study', exact: true });
  await card.click();
  const preview = page.getByRole('dialog', { name: 'Published camera study' });
  const player = preview.locator('video');
  await expect(player).toBeVisible();
  const bounds = await player.boundingBox();
  if (!bounds) throw new Error('Missing visible video playback controls');
  await player.click({ position: { x: 24, y: bounds.height - 24 } });
  await expect(player).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(preview).toBeHidden();
  await expect(card).toBeFocused();
});

test('real CMS-fixture video playback is muted, singular, paused on leave and dialog opening, and respects a changed reduced-motion preference', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/create?model=media-video-v1&kind=video');
  const gallery = page.locator('#studio').getByRole('list');
  const firstCard = gallery.getByRole('button', { name: 'Published camera study', exact: true });
  const secondCard = gallery.getByRole('button', { name: 'Published camera study 2', exact: true });
  await firstCard.hover({ position: { x: 20, y: 20 } });
  const first = await gallery.locator('video').elementHandle();
  if (!first) throw new Error('Expected active preview');
  await expect
    .poll(() =>
      first.evaluate(
        (video) =>
          video instanceof HTMLVideoElement &&
          !video.paused &&
          video.currentTime > 0 &&
          video.muted,
      ),
    )
    .toBe(true);
  await page.mouse.move(0, 0);
  await expect(gallery.locator('video')).toHaveCount(0);
  expect(await first.evaluate((video) => video instanceof HTMLVideoElement && video.paused)).toBe(
    true,
  );
  await secondCard.hover({ position: { x: 20, y: 20 } });
  const second = await gallery.locator('video').elementHandle();
  if (!second) throw new Error('Expected second active preview');
  await expect
    .poll(() =>
      second.evaluate(
        (video) => video instanceof HTMLVideoElement && !video.paused && video.currentTime > 0,
      ),
    )
    .toBe(true);
  await expect(gallery.locator('video')).toHaveCount(1);
  await secondCard.click();
  const preview = page.getByRole('dialog', { name: 'Published camera study 2' });
  await expect(preview).toBeVisible();
  await expect(gallery.locator('video')).toHaveCount(0);
  expect(await second.evaluate((video) => video instanceof HTMLVideoElement && video.paused)).toBe(
    true,
  );
  expect(
    await preview
      .locator('video')
      .evaluate((video) => video instanceof HTMLVideoElement && video.controls && video.paused),
  ).toBe(true);
  await page.keyboard.press('Escape');
  await page.locator('#studio').getByRole('textbox', { name: 'Prompt', exact: true }).focus();
  await firstCard.hover({ position: { x: 20, y: 20 } });
  const current = gallery.locator('video');
  await expect
    .poll(() =>
      current.evaluate(
        (video) => video instanceof HTMLVideoElement && !video.paused && video.currentTime > 0,
      ),
    )
    .toBe(true);
  const beforeReduction = await current.evaluate((video) =>
    video instanceof HTMLVideoElement ? video.currentTime : -1,
  );
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect
    .poll(() => current.evaluate((video) => video instanceof HTMLVideoElement && video.paused), {
      timeout: 1000,
    })
    .toBe(true);
  expect(
    await current.evaluate((video) =>
      video instanceof HTMLVideoElement ? video.currentTime : Infinity,
    ),
  ).toBeLessThan(beforeReduction + 1);
  await page.mouse.move(0, 0);
  await secondCard.hover({ position: { x: 20, y: 20 } });
  await expect
    .poll(() =>
      gallery
        .locator('video')
        .evaluate(
          (video) => video instanceof HTMLVideoElement && video.paused && video.currentTime === 0,
        ),
    )
    .toBe(true);
  await page.screenshot({ path: 'output/creation-video-reduced-motion.png' });
});
