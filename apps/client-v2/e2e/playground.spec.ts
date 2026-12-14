import type { Locator } from '@playwright/test';
import { test, expect } from './support/auth-fixture';

const textPath = '/models/minimax-m3-1-flash#studio';
const imagePath = '/models/media-image-v1#studio';
const videoPath = '/models/media-video-v1#studio';
const speechPath = '/models/media-speech-v1#studio';

function optionValues(select: Locator) {
  return select
    .locator('option[value]:not([value=""])')
    .evaluateAll((options) => options.map((option) => option.getAttribute('value') ?? ''));
}

test('anonymous chat asks for sign in and Escape preserves the draft', async ({ page }) => {
  await page.goto(textPath);
  const trial = page.locator('#studio');
  const message = trial.getByRole('textbox', { name: 'Message' });
  const send = trial.getByRole('button', { name: 'Send', exact: true });
  await message.fill('Keep this draft');
  await send.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(message).toHaveValue('Keep this draft');
  await expect(send).toBeFocused();
});

test('chat renders the native response and forwards the completed turn', async ({ page, auth }) => {
  await auth.login(textPath);
  const trial = page.locator('#studio');
  const message = trial.getByRole('textbox', { name: 'Message' });
  await message.fill('Native gateway question');
  await trial.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(trial.getByRole('log')).toContainText('这是流式回复：Native gateway question');
  const next = page.waitForRequest(
    (request) =>
      request.method() === 'POST' && new URL(request.url()).pathname === '/api/playground',
  );
  await message.fill('Follow-up question');
  await message.press('Enter');
  expect((await next).postDataJSON()).toMatchObject({
    operation: 'text.chat',
    modelSlug: 'minimax-m3-1-flash',
    messages: [
      { role: 'user', content: 'Native gateway question' },
      { role: 'assistant', content: expect.stringContaining('Native gateway question') },
      { role: 'user', content: 'Follow-up question' },
    ],
  });
  await expect(trial.getByRole('log')).toContainText('这是流式回复：Follow-up question');
});

for (const [slug, input, button] of [
  ['demo-lyra-text-v1', 'Message', 'Send'],
  ['media-h3-v1', 'Prompt', 'Generate'],
] as const) {
  test(`${slug} shows its Playground and reports unavailability only on submit`, async ({
    page,
  }) => {
    const requests: string[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/playground') requests.push(request.url());
    });
    await page.goto(`/models/${slug}#overview`);
    await page.getByRole('link', { name: 'Try model', exact: true }).click();
    const trial = page.locator('#studio');
    const prompt = trial.getByRole('textbox', { name: input, exact: true });
    await expect(prompt).toBeVisible();
    await expect(trial.getByRole('alert')).toHaveCount(0);
    const setting = trial.getByRole(slug === 'media-h3-v1' ? 'combobox' : 'spinbutton', {
      name: slug === 'media-h3-v1' ? 'Reference duration' : 'Max output tokens',
    });
    if (slug === 'media-h3-v1') await setting.selectOption({ index: 1 });
    else await setting.fill('1000');
    const selectedSetting = await setting.inputValue();
    await prompt.fill('Keep this input');
    await trial.getByRole('button', { name: button === 'Generate' ? /^Generate/ : button }).click();
    await expect(trial.getByRole(input === 'Message' ? 'status' : 'alert')).toBeVisible();
    await expect(prompt).toHaveValue('Keep this input');
    await expect(setting).toHaveValue(selectedSetting);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(requests).toEqual([]);
  });
}

for (const [kind, path, mime] of [
  ['image', imagePath, 'image/png'],
  ['video', videoPath, 'video/mp4'],
] as const) {
  test(`${kind} model detail trial renders a downloadable result without a top-up action`, async ({
    page,
    auth,
  }) => {
    await auth.login(path);
    const trial = page.locator('#studio');
    await trial.getByRole('textbox', { name: 'Prompt', exact: true }).fill('A local fixture scene');
    const generated = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/playground' &&
        response.request().method() === (kind === 'video' ? 'GET' : 'POST') &&
        (kind !== 'video' ||
          (new URL(response.url()).searchParams.has('video') && response.status() !== 202)),
    );
    await trial.getByRole('button', { name: /^Generate/ }).click();
    expect((await generated).headers()['content-type']).toBe(mime);
    await expect(trial.getByRole('link', { name: 'Download' })).toHaveAttribute('href', /^blob:/);
    await page.reload();
    await expect(trial.getByRole('link', { name: 'Download' })).toHaveCount(0);
    await expect(trial.getByRole('link', { name: 'Top up' })).toHaveCount(0);
    await trial.getByRole('tab', { name: 'Task history' }).click();
    await expect(trial.getByRole('alert')).toBeVisible();
  });
}

test('video duration is cleared when the new resolution excludes it', async ({ page, auth }) => {
  await auth.login(videoPath);
  const trial = page.locator('#studio');
  const duration = trial.getByRole('combobox', { name: 'Duration', exact: true });
  const resolution = trial.getByRole('combobox', { name: 'Resolution', exact: true });
  const generate = trial.getByRole('button', { name: /^Generate/ });
  const initialResolution = await resolution.inputValue();
  const alternate = (await optionValues(resolution)).find((value) => value !== initialResolution);
  if (!alternate) throw new Error('Expected an alternate published resolution');
  const before = await optionValues(duration);
  await resolution.selectOption(alternate);
  const supported = await optionValues(duration);
  const invalid = before.find((value) => !supported.includes(value));
  const [valid] = supported;
  if (!invalid || !valid) throw new Error('Expected the new resolution to exclude a duration');
  await resolution.selectOption(initialResolution);
  await trial.getByRole('textbox', { name: 'Prompt', exact: true }).fill('A mountain at dawn');
  await duration.selectOption(invalid);
  await resolution.selectOption(alternate);
  await expect(duration).toHaveValue('');
  await expect(generate).toBeDisabled();
  await duration.selectOption(valid);
  await expect(generate).toBeEnabled();
  const submitted = page.waitForRequest(
    (request) =>
      request.method() === 'POST' && new URL(request.url()).pathname === '/api/playground',
  );
  await generate.click();
  expect((await submitted).postDataJSON()).toMatchObject({
    settings: { durationSeconds: Number(valid) },
  });
  await expect(trial.getByRole('link', { name: 'Download' })).toBeVisible();
});

test('stopping an accepted video resumes the same task without another paid submission', async ({
  page,
  auth,
}) => {
  await auth.login(videoPath);
  const release = Promise.withResolvers<void>();
  let intercepted = false;
  await page.route(
    (url) => url.pathname === '/api/playground' && url.searchParams.has('video'),
    async (route) => {
      if (intercepted) return route.continue();
      intercepted = true;
      await release.promise;
      await route.abort().catch(() => {});
    },
  );
  const submissions: string[] = [];
  const lookups: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname !== '/api/playground') return;
    if (request.method() === 'POST') submissions.push(request.url());
    if (request.method() === 'GET' && url.searchParams.has('video'))
      lookups.push(url.searchParams.get('video') ?? '');
  });
  const trial = page.locator('#studio');
  await trial.getByRole('textbox', { name: 'Prompt', exact: true }).fill('A mountain at dawn');
  await trial.getByRole('button', { name: /^Generate/ }).click();
  try {
    await expect.poll(() => intercepted).toBe(true);
    await expect(trial.getByRole('button', { name: 'Input JSON' })).toBeDisabled();
    await expect(trial.getByRole('button', { name: 'Output JSON' })).toBeDisabled();
    await trial.getByRole('button', { name: 'Stop waiting' }).click();
    await expect(trial.getByRole('button', { name: /^Generate/ })).toBeDisabled();
    await trial.getByRole('button', { name: 'Check original request' }).click();
  } finally {
    release.resolve();
  }
  await expect(trial.getByRole('link', { name: 'Download' })).toHaveAttribute('href', /^blob:/);
  expect(submissions).toHaveLength(1);
  expect(lookups.length).toBeGreaterThanOrEqual(2);
  expect(lookups[0]).toMatch(/^video_fixture-/);
  expect(new Set(lookups)).toEqual(new Set([lookups[0]]));
});

test('speech uses the selected voice and plays the returned audio', async ({ page, auth }) => {
  await auth.login(speechPath);
  const trial = page.locator('#studio');
  const voice = trial.getByRole('combobox', { name: 'Voice', exact: true });
  const initialVoice = await voice.inputValue();
  const alternateVoice = (await optionValues(voice)).find((value) => value !== initialVoice);
  if (!alternateVoice) throw new Error('Expected a second published voice');
  await voice.selectOption(alternateVoice);
  await trial.getByRole('textbox', { name: 'Text', exact: true }).fill('Read this aloud.');
  const submitted = page.waitForRequest(
    (request) =>
      request.method() === 'POST' && new URL(request.url()).pathname === '/api/playground',
  );
  await trial.getByRole('button', { name: /^Generate/ }).click();
  expect((await submitted).postDataJSON()).toMatchObject({ settings: { voice: alternateVoice } });
  await expect(trial.getByRole('link', { name: 'Download' })).toHaveAttribute('href', /^blob:/);
  await expect(trial.locator('audio')).toHaveCount(1);
});

for (const [path, operation] of [
  [imagePath, 'image.edit'],
  [videoPath, 'video.image-to-video'],
] as const) {
  test(`${operation} keeps the prompt and requires a reference before submitting`, async ({
    page,
    auth,
  }) => {
    await auth.login(path);
    const trial = page.locator('#studio');
    const prompt = trial.getByRole('textbox', { name: 'Prompt', exact: true });
    const generate = trial.getByRole('button', { name: /^Generate/ });
    await prompt.fill('A mountain at dawn');
    await trial.getByRole('combobox', { name: 'Operation' }).selectOption(operation);
    await expect(prompt).toHaveValue('A mountain at dawn');
    await expect(generate).toBeDisabled();
    const validPng = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      return canvas.toDataURL('image/png').split(',')[1];
    });
    await trial
      .locator('input[type="file"]')
      .first()
      .setInputFiles({
        name: 'reference.png',
        mimeType: 'image/png',
        buffer: Buffer.from(validPng, 'base64'),
      });
    await expect(generate).toBeEnabled();
    const submitted = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname === '/api/playground' && request.method() === 'POST',
    );
    await generate.click();
    expect((await submitted).headers()['content-type']).toMatch(/^application\/json/);
    expect((await submitted).postDataJSON().references).toHaveLength(1);
    await expect(trial.getByRole('link', { name: 'Download' })).toHaveAttribute('href', /^blob:/);
  });
}

for (const [kind, path] of [
  ['chat', textPath],
  ['image', imagePath],
  ['video', videoPath],
] as const) {
  test(`${kind} lost response recovers the original intent after refresh without a second generation`, async ({
    page,
    auth,
  }) => {
    await auth.login(path);
    const submissions: string[] = [];
    const recoveries: string[] = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname !== '/api/playground') return;
      if (request.method() === 'POST') submissions.push(request.headers()['idempotency-key']);
      if (url.searchParams.has('intent') || url.searchParams.has('request'))
        recoveries.push(request.url());
    });
    let lost = false;
    await page.route('**/api/playground', async (route) => {
      if (route.request().method() !== 'POST' || lost) return route.continue();
      lost = true;
      const response = await route.fetch();
      expect(response.headers()['x-oneaster-request-id']).toMatch(/^request_/);
      await route.abort();
    });
    const trial = page.locator('#studio');
    const prompt = 'Preserve this original generation';
    await trial
      .getByRole('textbox', { name: kind === 'chat' ? 'Message' : 'Prompt', exact: true })
      .fill(prompt);
    await trial.getByRole('button', { name: kind === 'chat' ? 'Send' : /^Generate/ }).click();
    if (kind === 'chat')
      await expect(trial.getByRole('log')).toContainText(`这是流式回复：${prompt}`);
    else
      await expect(trial.getByRole('link', { name: 'Download' })).toHaveAttribute('href', /^blob:/);
    expect(submissions).toHaveLength(1);
    expect(submissions[0]).toMatch(/^[\da-f-]{36}$/);
    expect(recoveries.length).toBeGreaterThan(0);
    await page.reload();
    if (kind === 'chat')
      await expect(trial.getByRole('log')).toContainText(`这是流式回复：${prompt}`);
    else await expect(trial.getByRole('link', { name: 'Download' })).toHaveCount(0);
    expect(submissions).toHaveLength(1);
    const stored = await page.evaluate(() => Object.values(sessionStorage).join(''));
    expect(stored).not.toContain(prompt);
    expect(stored).not.toContain('access_token');
  });
}
