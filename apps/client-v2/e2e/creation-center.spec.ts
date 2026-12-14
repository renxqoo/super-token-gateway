import { readFileSync } from 'node:fs';
import { test, expect } from './support/auth-fixture';

const imagePath = '/create?model=media-image-v1&kind=image';
const videoPath = '/create?model=media-video-v1&kind=video';
const png = readFileSync('scripts/content-e2e/fixtures/model.png');

test('published preview applies the full supported preset with Undo; one paid submission freezes its inputs while the next draft changes', async ({
  page,
  auth,
}) => {
  await auth.login(imagePath);
  const studio = page.locator('#studio');
  const prompt = studio.getByRole('textbox', { name: 'Prompt', exact: true });
  await prompt.fill('My initial draft');
  await studio.getByRole('combobox', { name: 'Aspect Ratio', exact: true }).click();
  await page.getByRole('option', { name: '1:1', exact: true }).click();
  const card = studio.getByRole('button', { name: 'Published blue artwork', exact: true });
  await card.click();
  const preview = page.getByRole('dialog', { name: 'Published blue artwork' });
  await expect(preview.getByText('CMS published example')).toBeVisible();
  await expect(
    preview.getByText('Blue mountains beneath a silver moon', { exact: true }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(card).toBeFocused();
  await card.click();
  let posts = 0;
  const held = Promise.withResolvers<void>();
  let submitted: Record<string, unknown> | undefined;
  await page.route('**/api/playground', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    posts++;
    submitted = route.request().postDataJSON();
    await held.promise;
    await route.fulfill({
      json: {
        items: [0, 1, 2].map(() => ({
          type: 'image',
          mime_type: 'image/png',
          data: png.toString('base64'),
        })),
      },
    });
  });
  await preview.getByRole('button', { name: 'Make something like this' }).click();
  await expect(preview).toHaveCount(0);
  await expect(prompt).toHaveValue('Blue mountains beneath a silver moon');
  await expect(studio.getByRole('combobox', { name: 'Aspect Ratio', exact: true })).toHaveText(
    '16:9',
  );
  expect(posts).toBe(0);
  await studio.getByRole('button', { name: 'Undo recipe' }).click();
  await expect(prompt).toHaveValue('My initial draft');
  await expect(studio.getByRole('combobox', { name: 'Aspect Ratio', exact: true })).toHaveText(
    '1:1',
  );
  await card.click();
  await preview.getByRole('button', { name: 'Make something like this' }).click();
  const generate = studio.getByRole('button', { name: /^Generate/ });
  await generate.dblclick();
  await expect(studio.getByRole('button', { name: /Submitting|Generating/ })).toHaveAttribute(
    'aria-busy',
    'true',
  );
  await expect(studio.getByRole('radio', { name: 'Video', exact: true })).toBeDisabled();
  await expect(studio.getByRole('combobox', { name: 'Model' })).toBeDisabled();
  await expect.poll(() => posts).toBe(1);
  await prompt.fill('A new draft while the first task is running');
  const task = studio.getByRole('article', { name: 'My Generations' });
  await expect(
    task.getByText('Blue mountains beneath a silver moon', { exact: true }),
  ).toBeVisible();
  await expect(task.getByText('A new draft while the first task is running')).toHaveCount(0);
  held.resolve();
  await expect(task.getByRole('link', { name: 'Download' })).toHaveCount(3);
  await expect(prompt).toHaveValue('A new draft while the first task is running');
  expect(submitted).toMatchObject({
    modelSlug: 'media-image-v1',
    expectedModelId: 'nano-banana-pro',
  });
  expect(JSON.parse(String(submitted?.nativeBody))).toMatchObject({
    prompt: 'Blue mountains beneath a silver moon',
    aspect_ratio: '16:9',
  });
  expect(posts).toBe(1);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(task.getByRole('button', { name: 'Use as first video frame' })).toHaveCount(0);
  await expect(task.getByRole('button', { name: 'Use as image reference' })).toHaveCount(3);
});

test('an uploaded first frame locks the creation model until the original paid task completes', async ({
  page,
  auth,
}) => {
  await auth.login(videoPath);
  let videoPosts = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/playground')
      videoPosts++;
  });
  const studio = page.locator('#studio');
  const selector = studio.getByRole('combobox', { name: 'Model' });
  await studio.getByRole('radio', { name: 'Image to video' }).click();
  await studio
    .getByRole('group', { name: 'Start Image' })
    .locator('input[type=file]')
    .setInputFiles({
      name: 'first-frame.png',
      mimeType: 'image/png',
      buffer: png,
    });
  await expect(studio.getByRole('img', { name: 'first-frame.png' })).toBeVisible();
  await studio.getByRole('textbox', { name: 'Prompt', exact: true }).fill('Animate this frame');
  const observing = page.waitForRequest((request) =>
    new URL(request.url()).searchParams.has('video'),
  );
  await studio.getByRole('button', { name: /^Generate/ }).click();
  const taskId = new URL((await observing).url()).searchParams.get('video');
  if (!taskId) throw new Error('Expected the accepted video task ID');
  await expect(selector).toBeDisabled();
  await studio.getByRole('button', { name: 'Stop waiting' }).click();
  await expect(selector).toBeDisabled();
  await studio.getByRole('textbox', { name: 'Prompt', exact: true }).fill('My next video draft');
  await expect(selector).toBeDisabled();
  await studio.getByRole('button', { name: 'Check original request' }).click();
  await expect(studio.getByRole('link', { name: 'Download' })).toBeVisible();
  await expect(selector).toBeEnabled();
  await expect(studio.getByRole('button', { name: taskId, exact: true })).toBeVisible();
  expect(videoPosts).toBe(1);
});

test('video stops observation and recovers the original task without another paid POST', async ({
  page,
  auth,
}) => {
  await auth.login(videoPath);
  const studio = page.locator('#studio');
  await studio.getByRole('button', { name: 'Published camera study', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Make something like this' }).click();
  let posts = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/playground')
      posts++;
  });
  const observing = page.waitForRequest((request) =>
    new URL(request.url()).searchParams.has('video'),
  );
  await studio.getByRole('button', { name: /^Generate/ }).click();
  await observing;
  await studio.getByRole('button', { name: 'Stop waiting' }).click();
  await expect(studio.getByRole('radio', { name: 'Video', exact: true })).toBeDisabled();
  await studio.getByRole('button', { name: 'Check original request' }).click();
  await expect(studio.getByRole('link', { name: 'Download' })).toBeVisible();
  expect(posts).toBe(1);
});

test('anonymous creation never requests private history and sign in returns to the selected model and kind', async ({
  page,
}) => {
  let privateReads = 0;
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/playground/generations')) privateReads++;
  });
  await page.goto(videoPath);
  const studio = page.locator('#studio');
  await studio.getByRole('tab', { name: 'My creations' }).click();
  expect(privateReads).toBe(0);
  await studio
    .getByRole('textbox', { name: 'Prompt', exact: true })
    .fill('A quiet ocean at sunrise');
  await studio.getByRole('button', { name: /^Generate/ }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL((url) => {
    const target = new URL(url.searchParams.get('next') ?? '/', 'https://oneaster.test');
    return (
      url.pathname === '/login' &&
      target.pathname === '/create' &&
      target.searchParams.get('model') === 'media-video-v1' &&
      target.searchParams.get('kind') === 'video' &&
      /^[0-9a-f-]{36}$/.test(target.searchParams.get('continuation') ?? '') &&
      target.hash === '#studio'
    );
  });
  expect(privateReads).toBe(0);
});

test('failed submission isolates its field error and retains recovery until explicit discard permits a new paid intent', async ({
  page,
  auth,
}) => {
  await auth.login(imagePath);
  const studio = page.locator('#studio');
  const prompt = studio.getByRole('textbox', { name: 'Prompt', exact: true });
  const held = Promise.withResolvers<void>();
  let posts = 0;
  await page.route('**/api/playground', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    posts++;
    await held.promise;
    return route.fulfill({ status: 400, headers: { 'X-OneAster-Playground-Field': 'resolution' } });
  });
  const original = `Frozen task ${'complete input detail '.repeat(18)}`;
  await prompt.fill(original);
  await studio.getByRole('button', { name: /^Generate/ }).click();
  await expect.poll(() => posts).toBe(1);
  await prompt.fill('My corrected next draft');
  await studio.getByRole('combobox', { name: 'Resolution' }).selectOption('2K');
  held.resolve();
  const task = studio.getByRole('article', { name: 'My Generations' });
  await expect(task.getByRole('alert')).toContainText('Resolution');
  await expect(task.getByText(original, { exact: true })).toBeHidden();
  await task.getByText(/^Prompt: Frozen task/).click();
  await expect(task.getByText(original, { exact: true })).toBeVisible();
  await expect(studio.getByRole('combobox', { name: 'Resolution' })).not.toHaveAttribute(
    'aria-invalid',
    'true',
  );
  await expect(prompt).toHaveValue('My corrected next draft');
  await expect(studio.getByRole('button', { name: /^Generate/ })).toBeDisabled();
  await expect(studio.getByRole('button', { name: 'Check original request' })).toBeVisible();
  expect(posts).toBe(1);
  await studio.getByRole('button', { name: 'Forget this task' }).click();
  await expect(studio.getByRole('button', { name: /^Generate/ })).toBeEnabled();
  expect(posts).toBe(1);
  await studio.getByRole('button', { name: /^Generate/ }).click();
  await expect.poll(() => posts).toBe(2);
});

test('current model history opens its shared image preview without another asset read or paid submission', async ({
  page,
  auth,
}) => {
  await auth.login(imagePath);
  const query = new URLSearchParams({
    locale: 'en',
    modelSlug: 'media-image-v1',
    expectedModelId: 'nano-banana-pro',
    kind: 'image',
  });
  const detail = {
    id: 'saved_1',
    request_id: 'saved_1',
    model: 'nano-banana-pro',
    kind: 'image',
    source: 'playground',
    operation: 'image.generate',
    status: 'succeeded',
    created_at: 1_800_000_000,
    updated_at: 1_800_000_005,
    task_id: null,
    prompt_excerpt: 'A saved creation from this model',
    input_available: true,
    failure: null,
    artifacts: [
      {
        key: 'output-a',
        type: 'image',
        mime_type: 'image/png',
        content_url: `/api/playground/generations/saved_1/assets/output-a/content?${query}`,
        availability: 'available',
        expires_at: null,
      },
    ],
    input: {
      prompt: 'Complete saved creation prompt',
      settings: { resolution: '1K', aspect_ratio: '1:1' },
      reference_assets: [],
    },
  };
  let posts = 0;
  let assetReads = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/playground')
      posts++;
  });
  await page.route('**/api/playground/generations**', async (route) => {
    const url = new URL(route.request().url());
    expect(url.searchParams.get('modelSlug')).toBe('media-image-v1');
    expect(url.searchParams.get('expectedModelId')).toBe('nano-banana-pro');
    if (url.pathname.endsWith('/content')) {
      assetReads++;
      return route.fulfill({ body: png, contentType: 'image/png' });
    }
    if (url.pathname.endsWith('/saved_1')) return route.fulfill({ json: detail });
    const { input: _input, ...summary } = detail;
    return route.fulfill({ json: { items: [summary], next_cursor: null } });
  });
  const studio = page.locator('#studio');
  await studio.getByRole('tab', { name: 'My creations' }).click();
  await expect(studio.getByText('A saved creation from this model')).toBeVisible();
  await expect
    .poll(() =>
      studio
        .getByRole('img', { name: 'A saved creation from this model', exact: true })
        .evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0),
    )
    .toBe(true);
  await expect(studio.getByRole('button', { name: 'Generation details' })).toHaveCount(0);
  const reads = assetReads;
  const enlarge = studio.getByRole('button', { name: 'Enlarge', exact: true });
  await enlarge.click();
  const dialog = page.getByRole('dialog', { name: 'Enlarge', exact: true });
  await expect(dialog.getByRole('img')).toHaveCount(1);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(enlarge).toBeFocused();
  expect(assetReads).toBe(reads);
  expect(posts).toBe(0);
});

for (const previous of ['failed', 'failed without retained output', 'interrupted'] as const) {
  test(`reopening creation handles a previous request (${previous}) without marking the blank draft invalid`, async ({
    page,
    auth,
  }) => {
    await auth.login(imagePath);
    const studio = page.locator('#studio');
    const prompt = studio.getByRole('textbox', { name: 'Prompt', exact: true });
    const model = studio.getByRole('combobox', { name: 'Model' });
    const generate = studio.getByRole('button', { name: /^Generate/ });
    const check = studio.getByRole('button', { name: 'Check original request' });
    const forget = studio.getByRole('button', { name: 'Forget this task' });
    const invalid = studio.getByText('Check the prompt, model settings and attached files.');
    const confirmation = Promise.withResolvers<void>();
    let posts = 0;
    let checks = 0;
    await page.route('**/api/playground**', async (route) => {
      if (route.request().method() === 'POST') {
        posts++;
        return route.fulfill({ status: 400 });
      }
      const query = new URL(route.request().url()).searchParams;
      if (query.has('result')) return route.fulfill({ status: 400 });
      if (!query.has('intent')) return route.continue();
      checks++;
      await confirmation.promise;
      return route.fulfill({
        json: {
          request_id: 'previous_request',
          status: previous === 'interrupted' ? 'interrupted' : 'failed',
          result_available: previous !== 'failed without retained output',
        },
      });
    });

    await prompt.fill('Previous image draft');
    await generate.click();
    await expect(invalid).toBeVisible();
    await page.reload();
    await expect.poll(() => checks).toBeGreaterThan(0);
    await expect(prompt).toHaveValue('');
    await expect(
      studio.getByRole('status').filter({ hasText: 'Checking original submission…' }),
    ).toBeVisible();
    await expect(generate).toBeDisabled();
    await expect(studio.getByRole('button', { name: /Submitting|Generating/ })).toHaveCount(0);
    confirmation.resolve();

    if (previous === 'interrupted') {
      await expect(
        studio.getByText(/The original request or charge is not yet confirmed/),
      ).toBeVisible();
      await expect(check).toBeVisible();
      await prompt.fill('New image draft');
      await expect(generate).toBeDisabled();
      await forget.click();
    } else {
      await expect(model).toBeEnabled();
      await expect(check).toHaveCount(0);
      await expect(forget).toHaveCount(0);
      const settledChecks = checks;
      await page.reload();
      await expect(studio.getByRole('link', { name: 'Top up' })).toBeVisible();
      await expect(prompt).toHaveValue('');
      await prompt.fill('New image draft');
      await expect(generate).toBeEnabled();
      expect(checks).toBe(settledChecks);
    }
    await expect(invalid).toHaveCount(0);
    await expect(studio.getByText('Finish this task before switching models')).toHaveCount(0);
    await expect(model).toBeEnabled();
    await expect(generate).toBeEnabled();
    expect(posts).toBe(1);
  });
}
