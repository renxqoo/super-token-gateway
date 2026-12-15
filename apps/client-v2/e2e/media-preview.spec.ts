import { test, expect } from './support/auth-fixture';
import type { Page } from '@playwright/test';

test('a completed image batch can be opened, zoomed, panned and browsed', async ({
  page,
  auth,
}) => {
  await auth.login('/create?kind=image');
  const png = await imageBytes(page);
  const response = Promise.withResolvers<void>();
  await page.route('**/api/playground', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await response.promise;
    return route.fulfill({
      json: {
        items: [0, 1].map(() => ({
          type: 'image',
          mime_type: 'image/png',
          data: png.toString('base64'),
        })),
      },
    });
  });
  try {
    const trial = page.locator('#studio');
    await trial
      .getByRole('textbox', { name: 'Prompt', exact: true })
      .fill('A quiet blue landscape');
    await trial.getByRole('button', { name: /^Generate/ }).click();
    const loading = trial.locator('[role=status][aria-busy=true]');
    await expect(loading).toBeVisible();
    response.resolve();
    const image = trial.getByRole('img', { name: 'A quiet blue landscape', exact: true }).first();
    await expect(image).toBeVisible();
    await expect(loading).toHaveCount(0);
    const trigger = trial.getByRole('button', { name: 'Enlarge', exact: true }).first();
    await trigger.click();
    const preview = page.getByRole('dialog', { name: 'Enlarge', exact: true });
    const viewport = page.viewportSize();
    if (!viewport) throw new Error('Missing viewport');
    await expect(preview.getByText('1 / 2', { exact: true })).toBeVisible();
    const original = await preview.getByRole('img').getAttribute('src');
    await preview.getByRole('button', { name: '+', exact: true }).click();
    await expect(preview.getByRole('button', { name: '125%', exact: true })).toBeVisible();
    const enlarged = await preview.getByRole('img').boundingBox();
    if (!enlarged) throw new Error('Missing enlarged image');
    const center = { x: enlarged.x + enlarged.width / 2, y: enlarged.y + enlarged.height / 2 };
    await page.mouse.move(center.x, center.y);
    await page.mouse.down();
    await page.mouse.move(center.x + 40, center.y + 20, { steps: 4 });
    await page.mouse.up();
    const pan = await preview.getByRole('img').evaluate((element) => {
      const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform);
      return { x: matrix.e, y: matrix.f };
    });
    expect(pan.x).toBeCloseTo(40, 0);
    expect(pan.y).toBeCloseTo(20, 0);
    await page.setViewportSize({ width: viewport.width - 80, height: viewport.height - 40 });
    await expect(preview.getByRole('button', { name: '100%', exact: true })).toBeVisible();
    await page.setViewportSize(viewport);

    await page.keyboard.press('ArrowRight');
    await expect(preview.getByText('2 / 2', { exact: true })).toBeVisible();
    await expect(preview.getByRole('img')).not.toHaveAttribute('src', original ?? '');
    await expect(preview.getByRole('button', { name: '100%', exact: true })).toBeVisible();
    await preview.getByRole('button', { name: '←', exact: true }).click();
    await expect(preview.getByRole('img')).toHaveAttribute('src', original ?? '');
    const zoomOut = preview.getByRole('button', { name: '−', exact: true });
    for (let count = 0; count < 3; count++) await zoomOut.click();
    await expect(preview.getByRole('button', { name: '30%', exact: true })).toBeVisible();
    await expect(zoomOut).toBeDisabled();
    await preview.getByRole('button', { name: '30%', exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(preview).toHaveCount(0);
    await expect(trigger).toBeFocused();
  } finally {
    response.resolve();
  }
});

async function imageBytes(page: Page) {
  return Buffer.from(
    await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 16;
      canvas.height = 9;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Missing canvas');
      context.fillStyle = '#5599bb';
      context.fillRect(0, 0, 16, 9);
      return canvas.toDataURL('image/png').split(',')[1];
    }),
    'base64',
  );
}
