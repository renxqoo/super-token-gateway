import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './support/auth-fixture';
const path = '/create?model=media-image-v1&kind=image';
const png = readFileSync('scripts/content-e2e/fixtures/model.png');
const promptText = '  Keep my private draft 银色肖像\n  ';
async function fillDraft(page: Page) {
  const studio = page.locator('#studio');
  await studio.getByRole('textbox', { name: 'Prompt', exact: true }).fill(promptText);
  await studio.getByRole('radio', { name: 'Image to image', exact: true }).click();
  await studio
    .getByRole('group', { name: 'Reference Images', exact: true })
    .locator('input[type=file]')
    .setInputFiles({ name: 'private-reference.png', mimeType: 'image/png', buffer: png });
  await expect(studio.getByAltText('private-reference.png')).toBeVisible();
}
test('returning from an unsubmitted login with browser Back restores the complete private draft without generation', async ({
  page,
  auth,
}) => {
  await auth.control();
  let generations = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/playground')
      generations++;
  });
  await page.goto(path);
  await fillDraft(page);
  await page
    .locator('#studio')
    .getByRole('button', { name: /^Generate/ })
    .click();
  await page.getByRole('dialog').getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login\?/);
  await page.goBack();
  await expect(
    page.locator('#studio').getByRole('textbox', { name: 'Prompt', exact: true }),
  ).toHaveValue(promptText);
  await expect(page.locator('#studio').getByAltText('private-reference.png')).toBeVisible();
  expect(generations).toBe(0);
});

test('same-tab sign in restores prompt and File without generating, then explicit submit preserves prompt whitespace', async ({
  page,
  auth,
}) => {
  let generations = 0;
  let submitted: Record<string, unknown> | undefined;
  await page.route('**/api/playground', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    generations++;
    submitted = route.request().postDataJSON();
    return route.fulfill({ body: png, contentType: 'image/png' });
  });
  await page.goto(path);
  await fillDraft(page);
  await page
    .locator('#studio')
    .getByRole('button', { name: /^Generate/ })
    .click();
  await page.getByRole('dialog').getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login\?/);
  await page.locator('input[name=username]').fill(auth.credentials.username);
  await page.locator('input[name=password]').fill(auth.credentials.password);
  await page.locator('form button[type=submit]').click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/create\?.*continuation=/);
  const studio = page.locator('#studio');
  await expect(studio.getByRole('textbox', { name: 'Prompt', exact: true })).toHaveValue(
    promptText,
  );
  await expect(studio.getByAltText('private-reference.png')).toBeVisible();
  expect(generations).toBe(0);
  const stored = await page.evaluate(() =>
    JSON.stringify({
      local: Object.fromEntries(Object.entries(localStorage)),
      session: Object.fromEntries(Object.entries(sessionStorage)),
      history: history.state,
    }),
  );
  expect(stored).not.toContain('Keep my private draft');
  expect(stored).not.toContain('private-reference.png');
  await page.screenshot({ path: 'output/creation-login-draft-restored.png', fullPage: true });
  await studio.getByRole('button', { name: /^Generate/ }).click();
  await expect(studio.getByRole('link', { name: 'Download', exact: true })).toHaveCount(1);
  expect(generations).toBe(1);
  expect(submitted?.prompt).toBe(promptText);
});

test('billing return restores the private draft without a discarded wallet read; reload cannot recover private files', async ({
  page,
  auth,
}) => {
  await auth.login(path);
  await fillDraft(page);
  let generations = 0;
  let walletReads = 0;
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (request.method() === 'POST' && url.pathname === '/api/playground') generations++;
    if (url.pathname === '/api/playground' && url.searchParams.get('wallet') === '1') walletReads++;
  });
  await page.locator('#studio').getByRole('link', { name: 'Top up' }).click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/console\/billing\?creationReturn=/);
  await page.getByRole('link', { name: 'Return to creation', exact: true }).click();
  await expect(
    page.locator('#studio').getByRole('textbox', { name: 'Prompt', exact: true }),
  ).toHaveValue(promptText);
  await expect(page.locator('#studio').getByAltText('private-reference.png')).toBeVisible();
  expect(walletReads).toBe(0);
  expect(generations).toBe(0);
  await page.reload();
  await expect(
    page.locator('#studio').getByRole('textbox', { name: 'Prompt', exact: true }),
  ).toHaveValue('');
  await expect(page.locator('#studio').getByAltText('private-reference.png')).toHaveCount(0);
  await expect(
    page.getByText(
      'This private draft is unavailable in this tab. You can preview the public artwork and apply it again.',
    ),
  ).toBeVisible();
  expect(generations).toBe(0);
});
