import type { Locator } from '@playwright/test';
import { expect, test } from './support/browser-fixture';
import { controlAuthTest } from './support/auth-control';
import { signInForTest } from './support/login-auth-test-user';

const screenshot = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1ioAAAAASUVORK5CYII=',
  'base64',
);
test.beforeEach(() => test.setTimeout(90000));

test('wide support pages keep the console gutters instead of leaving a gap beside the sidebar', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await signInForTest(page, '/console/support');
  const main = page.getByRole('main');
  const title = main.getByRole('heading', { name: 'Support', exact: true });
  const list = main.getByRole('region', { name: 'My tickets' });
  await expect(list).toBeVisible();
  const edges = await main.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      left: bounds.left + Number.parseFloat(style.paddingLeft),
      right: bounds.right - Number.parseFloat(style.paddingRight),
    };
  });
  const heading = await title.boundingBox();
  const table = await list.boundingBox();
  if (!heading || !table) throw new Error('Missing support heading or list');
  expect(heading.x).toBeCloseTo(edges.left, 0);
  expect(table.x).toBeCloseTo(edges.left, 0);
  expect(table.x + table.width).toBeCloseTo(edges.right, 0);
});

test('console support connects user creation, private screenshots, admin replies and status changes', async ({
  page,
  browser,
  watchStylesheets,
}) => {
  const failures: string[] = [];
  page.on('pageerror', (error) => failures.push(error.message));
  const credentials = await signInForTest(page, '/console/support');
  const user = await controlAuthTest(page.request, credentials);
  const queue = page.getByRole('region', { name: 'My tickets' });
  await expect(queue).toBeVisible();
  const queueBox = await queue.boundingBox();
  await page.getByRole('link', { name: 'New ticket', exact: true }).click();
  const form = page.getByRole('form', { name: 'New ticket' });
  await expect(page).toHaveURL('/console/support/new');
  await expect(queue).toHaveCount(0);
  await expect(form).toBeVisible();
  const formBox = await form.boundingBox();
  if (!queueBox || !formBox) throw new Error('Missing ticket list or creation form');
  expect(Math.abs(queueBox.x - formBox.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(queueBox.width - formBox.width)).toBeLessThanOrEqual(2);
  await form.getByLabel('Subject', { exact: true }).fill('Please inspect this generation');
  await page
    .getByLabel('Description', { exact: true })
    .fill('The task has not completed. Please check this original OneAster request.');
  await form.getByRole('combobox', { name: 'Type', exact: true }).click();
  await page.getByRole('option', { name: 'Generation', exact: true }).click();
  await page.getByRole('combobox', { name: 'Record type', exact: true }).click();
  await page.getByRole('option', { name: 'Request', exact: true }).click();
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page
    .getByRole('list', { name: 'Choose a record' })
    .getByRole('button', { name: new RegExp(`request-${user.id}`) })
    .click();
  await page
    .getByLabel('Screenshots', { exact: true })
    .setInputFiles({ name: 'screenshot.png', mimeType: 'image/png', buffer: screenshot });
  await expect(page.getByRole('button', { name: 'Remove screenshot' })).toBeEnabled();
  await page.getByRole('button', { name: 'View screenshot' }).click();
  await expect(page.getByRole('img', { name: 'Screenshots' })).toBeVisible();
  await page.getByRole('button', { name: 'Close preview' }).click();
  const submit = form.getByRole('button', { name: 'Submit ticket', exact: true });
  await expect(submit).toBeInViewport();
  await submit.click();
  await expect(page).toHaveURL(/\/console\/support\/[a-f0-9-]{36}$/);
  const id = new URL(page.url()).pathname.split('/').at(-1) ?? '';
  const subject = page.getByRole('heading', {
    name: 'Please inspect this generation',
    exact: true,
  });
  await expect(subject).toBeVisible();
  await expect(form).toHaveCount(0);
  await expect(queue).toHaveCount(0);
  const thread = page.getByRole('region', { name: 'Conversation' });
  await expect(thread.getByText(`request-${user.id}`, { exact: true })).toBeVisible();
  const threadBox = await thread.boundingBox();
  if (!threadBox) throw new Error('Missing conversation after submission');
  expect(Math.abs(threadBox.x - formBox.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(threadBox.width - formBox.width)).toBeLessThanOrEqual(2);
  await expect(thread.getByRole('button', { name: 'Send reply' })).toBeInViewport();
  await page.goBack();
  await expect(page).toHaveURL('/console/support');
  await queue.getByRole('link', { name: 'Please inspect this generation' }).click();
  await expect(subject).toBeVisible();
  await expect(
    page.getByText('The task has not completed. Please check this original OneAster request.'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'View screenshot' }).click();
  await expect(page.getByRole('img', { name: 'Screenshots' })).toBeVisible();
  const privateUrl = await page.getByRole('img', { name: 'Screenshots' }).getAttribute('src');
  expect(privateUrl).toMatch(/^blob:/);
  const toggleBox = await page.getByRole('button', { name: 'Close preview' }).boundingBox();
  const previewBox = await page.getByRole('button', { name: 'View screenshot' }).boundingBox();
  const downloadBox = await page.locator('a[download$=".png"]').boundingBox();
  if (!toggleBox || !previewBox || !downloadBox) throw new Error('Missing screenshot layout boxes');
  expect(previewBox.y).toBeGreaterThanOrEqual(toggleBox.y + toggleBox.height + 4);
  expect(Math.abs(previewBox.x - toggleBox.x)).toBeLessThanOrEqual(2);
  expect(downloadBox.x).toBeGreaterThanOrEqual(toggleBox.x + toggleBox.width + 4);
  await page.getByRole('button', { name: 'View screenshot' }).click();
  await expect(page.getByRole('dialog', { name: 'Screenshots' })).toBeVisible();
  await page
    .getByRole('dialog', { name: 'Screenshots' })
    .getByRole('button', { name: 'Close preview' })
    .click();
  await expect(page.getByRole('dialog', { name: 'Screenshots' })).toHaveCount(0);
  await page.screenshot({
    path: test.info().outputPath('support-user-detail.png'),
    fullPage: true,
  });
  const administrator = await browser.newContext({ baseURL: new URL(page.url()).origin });
  watchStylesheets(administrator);
  try {
    const adminPage = await administrator.newPage();
    const adminCredentials = await signInForTest(adminPage, '/console/support');
    await controlAuthTest(adminPage.request, adminCredentials, { role: 10 });
    await adminPage.reload();
    await adminPage.getByRole('link', { name: 'Manage tickets', exact: true }).click();
    await adminPage.getByLabel('User ID', { exact: true }).fill(user.id);
    await adminPage.getByRole('button', { name: 'Apply filter' }).click();
    await expect(adminPage).toHaveURL((url) => url.searchParams.get('user_id') === user.id);
    await adminPage.setViewportSize({ width: 320, height: 760 });
    const row = adminPage.getByRole('row').filter({ hasText: 'Please inspect this generation' });
    await expect(row.getByText(`User ID ${user.id}`)).toBeVisible();
    await adminPage.setViewportSize({ width: 1440, height: 1000 });
    await row.getByRole('link', { name: 'Please inspect this generation' }).click();
    await adminPage.getByRole('button', { name: 'View screenshot' }).click();
    await expect(adminPage.getByRole('img', { name: 'Screenshots' })).toBeVisible();
    await adminPage
      .getByRole('textbox', { name: 'Reply', exact: true })
      .fill('We are checking this request.');
    await adminPage.getByRole('button', { name: 'Send reply', exact: true }).click();
    await expect(adminPage.getByText('Reply sent.', { exact: true })).toBeVisible();
    await expect(
      adminPage.getByText('We are checking this request.', { exact: true }),
    ).toBeVisible();
    await adminPage.getByRole('combobox', { name: 'Change status' }).click();
    await adminPage.getByRole('option', { name: 'Resolved', exact: true }).click();
    await expect(adminPage.getByRole('combobox', { name: 'Change status' })).toHaveText('Resolved');
    await expect(adminPage.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(page.getByText('We are checking this request.', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reopen ticket', exact: true })).toBeVisible();
    await page
      .getByRole('textbox', { name: 'Reply', exact: true })
      .fill('The issue still happens after trying again.');
    await page.getByRole('button', { name: 'Send reply', exact: true }).click();
    await expect(page.getByText('Reply sent.', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Close ticket', exact: true }).click();
    await page
      .getByRole('dialog', { name: 'Close ticket' })
      .getByRole('button', { name: 'Close ticket', exact: true })
      .click();
    await expect(page.getByRole('button', { name: 'Send reply', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Reopen ticket', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Reopen ticket', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Send reply', exact: true })).toBeEnabled();
    await controlAuthTest(adminPage.request, adminCredentials, { role: 1 });
    await adminPage.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(adminPage.getByRole('main').getByRole('alert')).toContainText('not allowed');
    await expect(
      adminPage.getByText(
        'The task has not completed. Please check this original OneAster request.',
      ),
    ).toHaveCount(0);
    await expect(adminPage.getByRole('textbox', { name: 'Reply' })).toHaveCount(0);
    await page.goto(`/console/support/${id}`);
    await expect(subject).toBeVisible();
    await expect(queue).toHaveCount(0);
    await expect(thread.getByText('We are checking this request.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Close ticket', exact: true })).toBeEnabled();
  } finally {
    await administrator.close();
  }
  expect(failures).toEqual([]);
});

test('other accounts cannot read a private support ticket', async ({
  page,
  browser,
  watchStylesheets,
}) => {
  await signInForTest(page, '/console/support/new');
  await page.getByLabel('Subject', { exact: true }).fill('Private support message');
  await page
    .getByLabel('Description', { exact: true })
    .fill('This description belongs to one signed-in account only.');
  await page.getByRole('button', { name: 'Submit ticket', exact: true }).click();
  await expect(page).toHaveURL(/\/console\/support\/[a-f0-9-]{36}$/);
  const id = new URL(page.url()).pathname.split('/').at(-1) ?? '';
  const outsider = await browser.newContext({ baseURL: new URL(page.url()).origin });
  watchStylesheets(outsider);
  try {
    const otherPage = await outsider.newPage();
    await signInForTest(otherPage, `/console/support/${id}`);
    await expect(otherPage.getByRole('main').getByRole('alert')).toContainText('does not exist');
    await expect(
      otherPage.getByText('This description belongs to one signed-in account only.'),
    ).toHaveCount(0);
    await otherPage.goto('/console/support/manage');
    await expect(otherPage.getByRole('main').getByRole('alert')).toContainText('not allowed');
  } finally {
    await outsider.close();
  }
});

for (const locale of ['en', 'ar'] as const) {
  test(`support creation controls fit narrow ${locale} forms`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 760 });
    await signInForTest(page, `/${locale}/console/support/new`);
    await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
    const form = page.getByRole('form');
    await expect(form.getByRole('textbox')).toHaveCount(2);
    await expect(form.getByRole('combobox')).toBeEnabled();
    for (const width of [320, 375]) {
      await page.setViewportSize({ width, height: 760 });
      await expect.poll(() => creationFieldsFit(form)).toBe(true);
    }
  });
}

function creationFieldsFit(form: Locator) {
  return form.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const controls = Array.from(
      element.querySelectorAll(
        '#support-create-title, #support-create-content, [role=combobox], button[aria-describedby~="support-create-files-hint"], button[type=submit]',
      ),
    );
    return (
      controls.length === 5 &&
      controls.every((control) => {
        const rect = control.getBoundingClientRect();
        return rect.width > 0 && rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
      })
    );
  });
}

test('A full queue keeps desktop and mobile navigation, filters and return position consistent', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const items = Array.from({ length: 20 }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    user_id: '6',
    type: 'other',
    title: `Review ticket ${i + 1}`,
    reference: null,
    status: 'open',
    version: 4,
    created_at: '2026-11-05T08:00:00.000Z',
    updated_at: '2026-11-05T08:00:00.000Z',
  }));
  await page.route('**/api/console/support/tickets**', async (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1);
    if (id === 'tickets')
      return route.fulfill({ json: { ok: true, data: { items, total: 20, page: 1, size: 20 } } });
    const ticket = items.find((i) => i.id === id);
    return route.fulfill({
      json: {
        ok: true,
        data: {
          ticket,
          messages: {
            items: [
              {
                id: '00000000-0000-4000-8000-000000000031',
                author_id: '6',
                author_role: 'user',
                content: `Body of ${ticket?.title}`,
                attachments: [],
                created_at: '2026-11-05T08:00:00.000Z',
              },
            ],
            page: 1,
            size: 20,
            total: 1,
            events: [],
          },
        },
      },
    });
  });
  await signInForTest(page, '/console/support?status=open&type=other');
  await page
    .getByRole('main')
    .getByRole('button', { name: 'Refresh', exact: true })
    .first()
    .click();
  const link = (index: number) =>
    page.getByRole('link', { name: `Review ticket ${index}`, exact: true });
  await expect(link(1)).toHaveCount(1);
  const thread = page.getByRole('region', { name: 'Conversation' });
  const queue = page.getByRole('region', { name: 'My tickets' });
  const back = page.getByRole('link', { name: 'Back to tickets', exact: true });
  await expect(thread).toHaveCount(0);
  await expect(link(1)).toBeInViewport();
  await link(20).scrollIntoViewIfNeeded();
  await expect(link(20)).toBeInViewport();
  await link(20).click();
  await expect(page).toHaveURL(`/console/support/${items[19].id}?status=open&type=other`);
  await expect(queue).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Review ticket 20' })).toBeInViewport();
  await expect(thread.getByText('Body of Review ticket 20', { exact: true })).toBeInViewport();
  const reply = thread.getByRole('textbox', { name: 'Reply', exact: true });
  await reply.fill('Keep this draft');
  await back.click();
  await expect(page).toHaveURL(`/console/support?status=open&type=other#ticket-${items[19].id}`);
  await expect(link(20)).toBeInViewport();
  await expect(link(20)).toBeFocused();
  await page.goBack();
  await expect(reply).toHaveValue('Keep this draft');
  await page.goBack();
  await expect(page).toHaveURL('/console/support?status=open&type=other');
  await expect(queue).toBeVisible();
  const create = page.getByRole('link', { name: 'New ticket', exact: true });
  await create.click();
  await expect(page).toHaveURL('/console/support/new?status=open&type=other');
  await expect(queue).toHaveCount(0);
  await expect(thread).toHaveCount(0);
  const field = page.getByLabel('Subject', { exact: true });
  await field.fill('Keep my issue');
  await page.goBack();
  await expect(queue).toBeVisible();
  await page.goForward();
  await expect(field).toHaveValue('Keep my issue');
  await back.click();
  await page.setViewportSize({ width: 390, height: 844 });
  await create.click();
  await expect(field).toHaveValue('Keep my issue');
  await expect(queue).toHaveCount(0);
  await back.click();
  await expect(page).toHaveURL('/console/support?status=open&type=other');
  await link(2).click();
  await expect(page).toHaveURL(`/console/support/${items[1].id}?status=open&type=other`);
  await expect(thread.getByText('Body of Review ticket 2', { exact: true })).toBeVisible();
  await expect(reply).toHaveValue('');
  await expect(queue).toHaveCount(0);
  await back.click();
  await expect(page).toHaveURL(`/console/support?status=open&type=other#ticket-${items[1].id}`);
  await expect(link(2)).toBeInViewport();
});

test('support breadcrumb leaves creation and returns to the ticket list', async ({ page }) => {
  await signInForTest(page, '/console/support');
  await page.getByRole('link', { name: 'New ticket', exact: true }).click();
  await expect(page.getByLabel('Subject', { exact: true })).toBeVisible();
  await page.locator('header a[href="/console/support"]').click();
  await expect(page).toHaveURL('/console/support');
  await expect(page.getByRole('region', { name: 'My tickets' })).toBeVisible();
  await expect(page.getByRole('form', { name: 'New ticket' })).toHaveCount(0);
});
