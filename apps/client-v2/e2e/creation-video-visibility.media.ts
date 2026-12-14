import { test, expect } from './support/auth-fixture';

test('a real browser tab visibility change pauses the active preview without a synthetic DOM visibility event', async ({
  page,
  context,
}) => {
  await page.goto('/en/create?model=media-video-v1&kind=video');
  await page.bringToFront();
  await page
    .locator('#studio')
    .getByRole('button', { name: 'Published camera study', exact: true })
    .hover({ position: { x: 20, y: 20 } });
  const video = await page.locator('#studio').getByRole('list').locator('video').elementHandle();
  if (!video) throw new Error('Missing active video');
  await expect
    .poll(() =>
      video.evaluate(
        (element) =>
          element instanceof HTMLVideoElement && !element.paused && element.currentTime > 0,
      ),
    )
    .toBe(true);
  const background = await context.newPage();
  try {
    await background.goto('about:blank');
    await background.bringToFront();
    await expect.poll(() => page.evaluate(() => document.hidden), { timeout: 1500 }).toBe(true);
    await expect
      .poll(
        () => video.evaluate((element) => element instanceof HTMLVideoElement && element.paused),
        { timeout: 1000 },
      )
      .toBe(true);
  } finally {
    await background.close();
  }
});
