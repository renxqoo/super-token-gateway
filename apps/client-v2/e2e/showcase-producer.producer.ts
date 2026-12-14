import { test, expect } from './support/auth-fixture';
import type { Page } from '@playwright/test';
const imagePath = '/en/create?model=fixture-nano-banana-pro&kind=image';
const videoPath = '/en/create?model=fixture-runway&kind=video';
async function artwork(page: Page, title: string) {
  await page.locator('#studio').getByRole('button', { name: title, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: title, exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}
test('real CMS publications drive four ready BFF recipes and atomic form application with Undo and zero generation POSTs', async ({
  page,
}) => {
  let posts = 0;
  const manifests: string[] = [];
  const references: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (request.method() === 'POST' && url.pathname.startsWith('/api/playground')) posts++;
    if (url.pathname === '/api/creation/showcase') manifests.push(request.url());
    if (url.pathname === '/api/creation/showcase-reference') references.push(request.url());
  });
  await applyImages(page);
  await applyVideos(page);
  expect(manifests).toHaveLength(4);
  expect(references).toHaveLength(2);
  expect(posts).toBe(0);
});

async function applyImages(page: Page) {
  await page.goto(imagePath);
  const prompt = page.locator('#studio').getByRole('textbox', { name: 'Prompt', exact: true });
  await prompt.fill('Private draft before applying');
  for (const operation of ['image.generate', 'image.edit']) {
    const preview = await artwork(page, `Synthetic adapter fixture ${operation}`);
    await preview.getByRole('button', { name: 'Make something like this', exact: true }).click();
    await expect(preview).toHaveCount(0);
    await expect(prompt).toHaveValue('  A silver portrait\n银色肖像  ');
    await expect(
      page.locator('#studio').getByRole('radio', {
        name: operation === 'image.edit' ? 'Image to image' : 'Text to image',
        exact: true,
      }),
    ).toBeChecked();
    if (operation === 'image.edit')
      await expect(
        page
          .locator('#studio')
          .getByRole('group', { name: 'Reference Images', exact: true })
          .getByRole('img'),
      ).toHaveCount(1);
    await page.screenshot({ path: `output/producer-${operation}-applied.png`, fullPage: true });
    await page.locator('#studio').getByRole('button', { name: 'Undo recipe' }).click();
    await expect(prompt).toHaveValue('Private draft before applying');
    await page.screenshot({ path: `output/producer-${operation}-undo.png`, fullPage: true });
  }
}
async function applyVideos(page: Page) {
  await page.goto(videoPath);
  const videoPrompt = page.locator('#studio').getByRole('textbox', { name: 'Prompt', exact: true });
  await videoPrompt.fill('Private video draft');
  for (const operation of ['video.text-to-video', 'video.image-to-video']) {
    const preview = await artwork(page, `Synthetic adapter fixture ${operation}`);
    await preview.getByRole('button', { name: 'Make something like this', exact: true }).click();
    await expect(preview).toHaveCount(0);
    await expect(videoPrompt).toHaveValue('  A silver portrait\n银色肖像  ');
    if (operation === 'video.image-to-video')
      await expect(
        page
          .locator('#studio')
          .getByRole('group', { name: 'Start Image', exact: true })
          .getByRole('img'),
      ).toHaveCount(1);
    await page.screenshot({ path: `output/producer-${operation}-applied.png`, fullPage: true });
    await page.locator('#studio').getByRole('button', { name: 'Undo recipe' }).click();
    await expect(videoPrompt).toHaveValue('Private video draft');
    await page.screenshot({ path: `output/producer-${operation}-undo.png`, fullPage: true });
  }
}
