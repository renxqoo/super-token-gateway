import { test, expect } from './support/auth-fixture';

test('switching the video model changes the selection without submitting a generation', async ({
  page,
  auth,
}) => {
  await auth.login('/create?kind=image');
  const studio = page.locator('#studio');
  await studio.getByRole('radio', { name: 'Video', exact: true }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get('kind') === 'video');
  const trigger = studio.getByRole('combobox', { name: 'Model', exact: true });
  await expect(studio.getByRole('radio', { name: 'Video', exact: true })).toBeChecked();
  let generations = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/playground')
      generations++;
  });
  await trigger.focus();
  await page.keyboard.press('ArrowDown');
  const list = page.getByRole('listbox');
  await expect(list.getByRole('option', { selected: true })).toHaveCount(1);
  const alternate = list.getByRole('option', { selected: false }).first();
  const name = await alternate.getAttribute('aria-label');
  if (!name) throw new Error('Expected another selectable video model');
  await alternate.click();
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === '/create' &&
      url.searchParams.get('kind') === 'video' &&
      Boolean(url.searchParams.get('model')),
  );
  await trigger.click();
  await expect(list.getByRole('option', { name, exact: true, selected: true })).toBeVisible();
  expect(generations).toBe(0);
});
