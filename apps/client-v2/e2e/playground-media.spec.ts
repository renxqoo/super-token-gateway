import { test, expect } from './support/auth-fixture';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type { Page } from '@playwright/test';

const imagePath = '/models/media-image-v1#studio';
const videoPath = '/models/media-video-v1#studio';
async function imageBytes(page: Page, mime = 'image/png') {
  const data = await page.evaluate((type) => {
    const canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 3;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas unavailable');
    context.fillStyle = '#00aabb';
    context.fillRect(0, 0, 4, 3);
    return canvas.toDataURL(type).split(',')[1];
  }, mime);
  return Buffer.from(data, 'base64');
}

test('multi-reference JPEG conversion, dropping, pasting, replacement and order survive a complete image batch', async ({
  page,
  auth,
}) => {
  await auth.login(imagePath);
  const trial = page.locator('#studio');
  const png = await imageBytes(page);
  const jpeg = await imageBytes(page, 'image/jpeg');
  const submissions: Record<string, unknown>[] = [];
  await page.route('**/api/playground', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    submissions.push(route.request().postDataJSON());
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
  await trial.getByRole('textbox', { name: 'Prompt', exact: true }).fill('Use all references');
  await trial.getByRole('combobox', { name: 'Operation' }).selectOption('image.edit');
  const group = trial.getByRole('group', { name: 'Reference Images' });
  await group
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name: 'first.jpg', mimeType: 'image/jpeg', buffer: jpeg });
  await expect(group.getByRole('img', { name: 'first.png' })).toBeVisible();
  await group.evaluate((element, base64) => {
    const file = new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], 'second.png', {
      type: 'image/png',
    });
    const data = new DataTransfer();
    data.items.add(file);
    element.dispatchEvent(
      new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }),
    );
  }, png.toString('base64'));
  await expect(group.getByRole('img', { name: 'second.png' })).toBeVisible();
  await group.evaluate((element, base64) => {
    const file = new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], 'third.png', {
      type: 'image/png',
    });
    const data = new DataTransfer();
    data.items.add(file);
    element.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
    );
  }, png.toString('base64'));
  await expect(group.getByRole('img', { name: 'third.png' })).toBeVisible();
  await group
    .getByLabel('Replace second.png')
    .setInputFiles({ name: 'replacement.png', mimeType: 'image/png', buffer: png });
  await expect(group.getByRole('img', { name: 'replacement.png' })).toBeVisible();
  await group.getByRole('button', { name: 'Remove first.png' }).click();
  await group.getByRole('button', { name: 'Move third.png earlier' }).click();
  expect(
    await group
      .getByRole('img')
      .evaluateAll((images) => images.map((image) => image.getAttribute('alt'))),
  ).toEqual(['third.png', 'replacement.png']);
  await trial.getByRole('button', { name: /^Generate/ }).click();
  await expect(trial.getByRole('link', { name: 'Download' })).toHaveCount(3);
  const thumbnail = trial.getByRole('button', { name: 'Use all references · 2' });
  const second = await thumbnail.locator('img').getAttribute('src');
  if (!second) throw new Error('Missing second image');
  await thumbnail.click();
  await expect(thumbnail).toHaveAttribute('aria-pressed', 'true');
  await expect(trial.getByRole('img', { name: 'Use all references', exact: true })).toHaveAttribute(
    'src',
    second,
  );
  await trial.getByRole('button', { name: 'Output JSON' }).click();
  const output = trial.getByRole('tabpanel', { name: 'Generation results' }).locator('pre');
  expect(JSON.parse(await output.innerText())).toEqual(
    Array.from({ length: 3 }, () => ({ type: 'image/png', size: png.length })),
  );
  await trial.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(thumbnail).toHaveAttribute('aria-pressed', 'true');
  await expect(trial.getByRole('img', { name: 'Use all references', exact: true })).toHaveAttribute(
    'src',
    second,
  );
  expect(submissions).toHaveLength(1);
  const submission = z
    .object({
      references: z.array(
        z.object({
          url: z.string(),
          mime_type: z.string(),
          role: z.string(),
          width: z.number(),
          height: z.number(),
        }),
      ),
      nativeBody: z.string(),
    })
    .parse(submissions[0]);
  expect(submission.references).toHaveLength(2);
  const { references } = submission;
  expect(
    references.every(
      (reference) =>
        reference.mime_type === 'image/png' &&
        reference.role === 'reference' &&
        reference.width === 4 &&
        reference.height === 3,
    ),
  ).toBe(true);
  expect(JSON.parse(submission.nativeBody).image).toEqual(references.map(({ url }) => url));
  await trial.getByRole('button', { name: 'Collapse workspace' }).click();
  await expect(trial.getByRole('textbox', { name: 'Prompt', exact: true })).toBeHidden();
  await trial.getByRole('button', { name: 'Open workspace' }).click();
  await expect(trial.getByRole('textbox', { name: 'Prompt', exact: true })).toHaveValue(
    'Use all references',
  );
  await expect(trial.getByRole('link', { name: 'Download' })).toHaveCount(3);
});

test('adding the first video frame keeps both desktop drop zones aligned and the same height', async ({
  page,
}) => {
  await page.goto(videoPath);
  const trial = page.locator('#studio');
  await trial.getByRole('combobox', { name: 'Operation' }).selectOption('video.image-to-video');
  const first = trial.getByRole('group', { name: 'Start Image' });
  const last = trial.getByRole('group', { name: 'Last frame (optional)' });
  await page.evaluate(() => document.fonts.ready);
  expect(await first.evaluate((element) => element.getBoundingClientRect().height)).toBe(96);
  await first
    .locator('input[type=file]')
    .first()
    .setInputFiles('src/modules/models/testing/showcase/reference.png');
  await expect(first.getByRole('img')).toBeVisible();
  const frames = await first.or(last).evaluateAll((elements) =>
    elements.map((element) => {
      const { top, height } = element.getBoundingClientRect();
      return { top, height };
    }),
  );
  expect(frames).toHaveLength(2);
  expect(frames[0].height).toBe(96);
  expect(frames[1]).toEqual(frames[0]);
});

test('video first and last frames swap roles and stop waiting resumes the same paid task', async ({
  page,
  auth,
}) => {
  await auth.login(videoPath);
  const png = await imageBytes(page);
  const trial = page.locator('#studio');
  await trial.getByRole('combobox', { name: 'Operation' }).selectOption('video.image-to-video');
  await trial
    .getByRole('textbox', { name: 'Prompt', exact: true })
    .fill('Animate between these frames');
  const generate = trial.getByRole('button', { name: /^Generate/ });
  await expect(generate).toBeDisabled();
  await trial
    .getByRole('group', { name: 'Start Image' })
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name: 'first.png', mimeType: 'image/png', buffer: png });
  await trial
    .getByRole('group', { name: 'Last frame (optional)' })
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name: 'last.png', mimeType: 'image/png', buffer: png });
  await trial.getByRole('button', { name: 'Swap first and last frames' }).click();
  await expect(trial.getByRole('group', { name: 'Start Image' }).getByRole('img')).toHaveAttribute(
    'alt',
    'last.png',
  );
  await expect(
    trial.getByRole('group', { name: 'Last frame (optional)' }).getByRole('img'),
  ).toHaveAttribute('alt', 'first.png');
  const submissions: unknown[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/playground')
      submissions.push(request.postDataJSON());
  });
  const observing = page.waitForRequest((request) =>
    new URL(request.url()).searchParams.has('video'),
  );
  const submitted = page.waitForRequest(
    (request) =>
      request.method() === 'POST' && new URL(request.url()).pathname === '/api/playground',
  );
  await generate.click();
  const body = (await submitted).postDataJSON();
  expect(body.references.map((reference: { role: string }) => reference.role)).toEqual([
    'first_frame',
    'last_frame',
  ]);
  expect(JSON.parse(body.nativeBody)).toMatchObject({
    input_reference: body.references[0].url,
    image_receipt: body.references[0].receipt,
    last_frame_reference: body.references[1].url,
    last_frame_receipt: body.references[1].receipt,
  });
  expect(JSON.parse(body.nativeBody).aspect_ratio).toBeUndefined();
  await observing;
  await trial.getByRole('button', { name: 'Stop waiting' }).click();
  await trial.getByRole('button', { name: 'Check original request' }).click();
  await expect(trial.getByRole('link', { name: 'Download' })).toBeVisible();
  expect(submissions).toHaveLength(1);
});

test('collapsing the narrow model workspace preserves its editable draft', async ({
  page,
  auth,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await auth.login('/models/media-image-v1#studio');
  const trial = page.locator('#studio');
  const draft = trial.getByRole('textbox', { name: 'Prompt', exact: true });
  const toggle = trial.locator('button[aria-expanded][aria-controls]').first();
  await draft.fill('Keep this image draft');
  await toggle.click();
  await expect(draft).not.toBeVisible();
  await toggle.click();
  await expect(draft).toHaveValue('Keep this image draft');
  await expect(draft).toBeEditable();
});

test('backend history pagination, whole-batch media preview and download remain read-only without generation details', async ({
  page,
  auth,
}) => {
  await auth.login(imagePath);
  const png = await imageBytes(page);
  const query = new URLSearchParams({
    locale: 'en',
    modelSlug: 'media-image-v1',
    expectedModelId: 'nano-banana-pro',
    kind: 'image',
  });
  const assetPath = (key: string) =>
    `/api/playground/generations/saved_1/assets/${key}/content?${query}`;
  const detail = {
    id: 'saved_1',
    request_id: 'saved_1',
    model: 'nano-banana-pro',
    kind: 'image',
    source: 'playground',
    operation: 'image.edit',
    status: 'succeeded',
    created_at: 1_800_000_000,
    updated_at: 1_800_000_005,
    task_id: null,
    prompt_excerpt: 'Saved prompt excerpt',
    input_available: true,
    failure: null,
    artifacts: ['output-a', 'output-b'].map((key) => ({
      key,
      type: 'image',
      mime_type: 'image/png',
      content_url: assetPath(key),
      availability: 'available',
      expires_at: null,
    })),
    input: {
      prompt: 'Complete original prompt from the backend',
      settings: { resolution: '1K', aspect_ratio: '1:1' },
      reference_assets: [
        {
          key: 'reference-a',
          role: 'reference',
          index: 0,
          name: 'valid.png',
          mime_type: 'image/png',
          content_url: assetPath('reference-a'),
          availability: 'available',
          expires_at: null,
        },
        {
          key: 'reference-b',
          role: 'reference',
          index: 1,
          name: 'expired.png',
          mime_type: 'image/png',
          content_url: null,
          availability: 'expired',
          expires_at: 1,
        },
      ],
    },
  };
  let posts = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/playground')
      posts++;
  });
  await page.route('**/api/playground/generations**', async (route) => {
    const url = new URL(route.request().url());
    expect(route.request().method()).toBe('GET');
    if (url.pathname.endsWith('/content'))
      return route.fulfill({ body: png, contentType: 'image/png' });
    if (url.pathname.endsWith('/saved_1')) return route.fulfill({ json: detail });
    const { input: _input, ...summary } = detail;
    return route.fulfill({
      json: {
        items: url.searchParams.has('cursor') ? [] : [summary],
        next_cursor: url.searchParams.has('cursor') ? null : 'next-page',
      },
    });
  });
  const trial = page.locator('#studio');
  await trial.getByRole('tab', { name: 'Task history' }).click();
  await expect(trial.getByText('Saved prompt excerpt', { exact: true })).toBeVisible();
  await trial.getByRole('button', { name: 'Load more' }).click();
  await expect(trial.getByRole('button', { name: 'Load more' })).toHaveCount(0);
  await expect(trial.getByRole('button', { name: 'Generation details' })).toHaveCount(0);
  await expect(trial.getByRole('img')).toHaveCount(2);
  const trigger = trial.getByRole('button', { name: 'Enlarge' }).first();
  await trigger.focus();
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Enlarge' });
  await expect(dialog.getByRole('img')).toBeVisible();
  await expect(dialog.getByText('Complete original prompt from the backend')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Reuse inputs' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  const downloaded = page.waitForEvent('download');
  await trial.getByRole('link', { name: 'Download' }).first().click();
  expect((await downloaded).suggestedFilename()).toBe('oneaster-output-a.png');
  expect(posts).toBe(0);
});

test('detail export downloads the chosen WebP or a doubled SVG without posting a second generation', async ({
  page,
  auth,
}) => {
  await auth.login(imagePath);
  const png = await imageBytes(page);
  let requests = 0;
  await page.route('**/api/playground', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    requests++;
    return route.fulfill({ body: png, contentType: 'image/png' });
  });
  const trial = page.locator('#studio');
  await trial.getByRole('textbox', { name: 'Prompt', exact: true }).fill('Local export');
  await trial.getByRole('button', { name: /^Generate/ }).click();
  const download = trial.getByRole('link', { name: 'Download' });
  await expect(download).toBeVisible();
  await trial.getByRole('button', { name: 'WebP' }).click();
  const webp = page.waitForEvent('download');
  await download.click();
  const original = await webp;
  expect(original.suggestedFilename()).toBe('oneaster-image.webp');
  const bytes = await readFile(await original.path());
  expect(new TextDecoder().decode(bytes.slice(8, 12))).toBe('WEBP');
  await trial.getByRole('button', { name: 'SVG' }).click();
  const doubled = page.waitForEvent('download');
  await trial.getByRole('button', { name: 'Upscale' }).click();
  const svg = await doubled;
  expect(svg.suggestedFilename()).toBe('oneaster-image.svg');
  const content = await readFile(await svg.path(), 'utf8');
  expect(content).toContain('width="8" height="6"');
  expect(content).toContain('data:image/png;base64,');
  expect(requests).toBe(1);
});

test('generated images offer download and image reference reuse without a video first-frame action', async ({
  page,
  auth,
}) => {
  await auth.login(imagePath);
  const png = await imageBytes(page);
  let posts = 0;
  await page.route('**/api/playground', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    posts++;
    return route.fulfill({ body: png, contentType: 'image/png' });
  });
  const trial = page.locator('#studio');
  await trial.getByRole('textbox', { name: 'Prompt', exact: true }).fill('Reuse this image');
  await trial.getByRole('button', { name: /^Generate/ }).click();
  await expect(trial.getByRole('link', { name: 'Download' })).toBeVisible();
  const reuse = trial.getByRole('button', { name: 'Use as image reference' });
  await expect(reuse).toBeVisible();
  await expect(trial.getByRole('button', { name: 'Use as first video frame' })).toHaveCount(0);
  await reuse.click();
  await expect(
    trial.getByRole('group', { name: 'Reference Images' }).getByRole('img'),
  ).toHaveAttribute('alt', 'generation.png');
  expect(posts).toBe(1);
});

for (const operation of ['transcribe', 'translate'] as const) {
  test(`real ${operation} audio multipart reaches Core and displays copyable downloadable text`, async ({
    page,
    auth,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await auth.login('/models/media-recognition-v1#studio');
    const trial = page.locator('#studio');
    await trial.getByRole('combobox', { name: 'Audio operation' }).selectOption(operation);
    const { mediaMp3 } = await import('../scripts/media-studio-e2e/minimax-media-fixtures');
    await trial
      .getByLabel('Audio file')
      .setInputFiles({ name: 'recording.mp3', mimeType: 'audio/mpeg', buffer: mediaMp3 });
    if (operation === 'transcribe')
      await trial.getByRole('textbox', { name: 'Language (optional)' }).fill('en');
    const posted = page.waitForRequest(
      (request) =>
        request.method() === 'POST' && new URL(request.url()).pathname === '/api/playground',
    );
    await trial.getByRole('button', { name: /^Generate/ }).click();
    const submitted = await posted;
    expect(submitted.headers()['x-oneaster-inference-key']).toBeUndefined();
    expect(submitted.headers()['idempotency-key']).toMatch(/^[\da-f-]{36}$/);
    const text =
      operation === 'transcribe'
        ? 'Recognized audio from the real multipart file.'
        : 'Translated audio from the real multipart file.';
    await expect(trial.getByText(text, { exact: true })).toBeVisible();
    await trial.getByRole('button', { name: 'Copy', exact: true }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(text);
    const downloaded = page.waitForEvent('download');
    await trial.getByRole('link', { name: 'Download' }).click();
    expect((await downloaded).suggestedFilename()).toBe('oneaster-audio.txt');
    await expect(trial.locator('audio')).toHaveCount(0);
  });
}

test('editing a reference during delayed PNG upload cancels the old generation before POST and only an explicit new generation submits the new file', async ({
  page,
  auth,
}) => {
  await auth.login(imagePath);
  const trial = page.locator('#studio');
  const png = await imageBytes(page);
  await trial.getByRole('textbox', { name: 'Prompt', exact: true }).fill('Use current material');
  await trial.getByRole('combobox', { name: 'Operation' }).selectOption('image.edit');
  const group = trial.getByRole('group', { name: 'Reference Images' });
  await group
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name: 'old.png', mimeType: 'image/png', buffer: png });
  await expect(group.getByRole('img', { name: 'old.png' })).toBeVisible();
  const held = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  const uploads: string[] = [];
  let posts = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/playground')
      posts++;
  });
  await page.route('**/api/playground/references', async (route) => {
    uploads.push(
      route
        .request()
        .postDataBuffer()
        ?.toString()
        .match(/filename="([^"]+)"/)?.[1] ?? 'missing',
    );
    const response = await route.fetch();
    if (uploads.length === 1) {
      ready.resolve();
      await held.promise;
      try {
        await route.fulfill({ response });
      } catch {}
      released.resolve();
      return;
    }
    await route.fulfill({ response });
  });
  await trial.getByRole('button', { name: /^Generate/ }).click();
  await ready.promise;
  await group
    .getByLabel('Replace old.png')
    .setInputFiles({ name: 'new.png', mimeType: 'image/png', buffer: png });
  await expect(group.getByRole('img', { name: 'new.png' })).toBeVisible();
  held.resolve();
  await released.promise;
  await expect(trial.getByRole('button', { name: /^Generate/ })).toBeEnabled();
  expect(posts).toBe(0);
  const submitted = page.waitForRequest(
    (request) =>
      request.method() === 'POST' && new URL(request.url()).pathname === '/api/playground',
  );
  await trial.getByRole('button', { name: /^Generate/ }).click();
  const body = (await submitted).postDataJSON();
  await expect(trial.getByRole('link', { name: 'Download' })).toBeVisible();
  expect(posts).toBe(1);
  expect(uploads).toEqual(['old.png', 'new.png']);
  expect(body.references).toHaveLength(1);
  expect(JSON.parse(body.nativeBody).image).toEqual([body.references[0].url]);
});
