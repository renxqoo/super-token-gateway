import { readFileSync } from 'node:fs';
import { test, expect } from './support/auth-fixture';

test.use({ viewport: { width: 1280, height: 1024 } });

test('Hub search and remix open an editable recipe in Studio without a generation', async ({
  page,
}) => {
  const posts: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/playground')
      posts.push(request.url());
  });
  await page.goto('/create');
  await expect(page).toHaveURL(/\/creative-hub$/);
  await expect(page.getByRole('heading', { name: 'AI Creative Hub' })).toBeVisible();
  await page.screenshot({ path: 'output/creative-hub.png', fullPage: true });
  await page.getByRole('searchbox').fill('silver moon');
  const work = page.getByRole('button', { name: 'Published blue artwork', exact: true });
  await work.click();
  const preview = page.getByRole('dialog', { name: 'Published blue artwork' });
  await preview.getByRole('link', { name: 'Remix in Studio' }).click();
  await expect(page).toHaveURL(/\/studio\?model=media-image-v1&kind=image&showcase=/);
  const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
  await expect(prompt).toHaveValue('Blue mountains beneath a silver moon');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByRole('button', { name: 'Copy cURL example' }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe('curl: nano-banana-pro image.generate');
  await page.getByRole('button', { name: 'Undo recipe' }).click();
  await expect(prompt).toHaveValue('');
  expect(posts).toEqual([]);
});

test('Studio switches from image to video, audio and chat with route-backed selection', async ({
  page,
  auth,
}) => {
  await auth.login('/studio?model=media-image-v1&kind=image');
  const studio = page.locator('#studio');
  await expect(studio.getByRole('textbox', { name: 'Prompt', exact: true })).toBeVisible();
  await expect(
    studio.getByRole('button', { name: /Enlarge · Published blue artwork$/ }),
  ).toBeAttached();
  await expect(studio.getByRole('button', { name: /^Generate/ })).toBeInViewport();
  await page.screenshot({ path: 'output/creative-image.png', fullPage: true });
  for (const [name, kind] of [
    ['Video', 'video'],
    ['Audio', 'audio'],
    ['Text / Chat', 'text'],
  ] as const) {
    const tab = studio.getByRole('radio', { name, exact: true });
    await tab.click();
    await expect(page).toHaveURL(new RegExp(`/studio\\?kind=${kind}$`));
    await expect(tab).toHaveAttribute('aria-checked', 'true');
    await expect(studio.getByRole('combobox', { name: 'Model', exact: true })).toBeVisible();
    await expect(studio.getByRole('textbox').first()).toBeVisible();
    if (kind === 'video')
      await expect(studio.getByRole('radio', { name: 'Image to video' })).toBeVisible();
    await page.screenshot({ path: `output/creative-${kind}.png`, fullPage: true });
  }
});

test('top bar sign in keeps the edited Studio draft through the return trip', async ({
  page,
  auth,
}) => {
  await page.goto('/studio?model=media-image-v1&kind=image');
  const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
  await prompt.fill('A quiet shore at sunset');
  await page.getByRole('link', { name: 'Sign in', exact: true }).click();
  await page.locator('input[name=username]').fill(auth.credentials.username);
  await page.locator('input[name=password]').fill(auth.credentials.password);
  await page.locator('form button[type=submit]').click();
  await expect(page).toHaveURL(/\/studio\?/);
  await expect(prompt).toHaveValue('A quiet shore at sunset');
});

test('animate uses the generated picture as a video frame without submitting another task', async ({
  page,
  auth,
}) => {
  const png = readFileSync('scripts/content-e2e/fixtures/model.png');
  let posts = 0;
  await page.route('**/api/playground', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    posts++;
    return route.fulfill({
      body: png,
      contentType: 'image/png',
      headers: { 'X-OneAster-Request-ID': 'image-216' },
    });
  });
  await auth.login('/studio?model=media-image-v1&kind=image');
  const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
  await prompt.fill('Shimmering blue waves');
  await page.getByRole('button', { name: /^Generate/ }).click();
  await expect(
    page
      .getByRole('article', { name: 'My Generations' })
      .getByRole('button', { name: 'Enlarge', exact: true }),
  ).toBeAttached();
  await page.screenshot({ path: 'output/creative-image-result.png', fullPage: true });
  await expect(page.getByRole('button', { name: 'image-216', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Animate in Video' }).click();
  await expect(page).toHaveURL(/kind=video&continuation=/);
  await expect(page.getByRole('group', { name: 'Start Image' }).getByRole('img')).toBeVisible();
  await expect(prompt).toHaveValue('Shimmering blue waves');
  await page.screenshot({ path: 'output/creative-frame.png', fullPage: true });
  expect(posts).toBe(1);
});

test('narrow RTL Hub and Studio keep their main content within the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  for (const [name, route] of [
    ['hub', '/ar/creative-hub'],
    ['studio', '/ar/studio?kind=image&model=media-image-v1'],
  ] as const) {
    await page.goto(route);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page).toHaveTitle(name === 'hub' ? /مركز الإبداع/ : /استوديو الإنشاء/);
    await expect(page.locator('main h1')).toBeAttached();
    await page.screenshot({ path: `output/creative-rtl-${name}.png`, fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      375,
    );
  }
});

test('Studio synthesizes the selected voice and offers the completed audio for download', async ({
  page,
  auth,
}) => {
  await auth.login('/studio?model=media-speech-v1&kind=audio');
  const studio = page.locator('#studio');
  const ash = studio.getByRole('button', { name: /^Ash/i });
  await ash.click();
  await expect(ash).toHaveAttribute('aria-pressed', 'true');
  await studio.getByRole('textbox', { name: 'Text', exact: true }).fill('Read this aloud.');
  const submitted = page.waitForRequest(
    (request) =>
      request.method() === 'POST' && new URL(request.url()).pathname === '/api/playground',
  );
  await studio.getByRole('button', { name: 'Synthesize audio' }).click();
  expect((await submitted).postDataJSON()).toMatchObject({ settings: { voice: 'ash' } });
  await expect(studio.getByRole('link', { name: 'Download' })).toHaveAttribute('href', /^blob:/);
  await expect(studio.locator('audio')).toHaveCount(1);
  await page.screenshot({ path: 'output/creative-speech.png', fullPage: true });
});

test('Studio exports a completed chat containing the prompt and streamed reply', async ({
  page,
  auth,
}) => {
  await auth.login('/studio?model=minimax-m3-1-flash&kind=text');
  const studio = page.locator('#studio');
  await studio.getByRole('textbox', { name: 'Message', exact: true }).fill('Ocean light');
  await studio.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(studio.getByRole('log')).toContainText('这是流式回复：Ocean light');
  const downloading = page.waitForEvent('download');
  await studio.getByRole('button', { name: 'Export MD' }).click();
  const transcript = readFileSync(await (await downloading).path(), 'utf8');
  expect(transcript).toContain('这是流式回复：Ocean light');
  expect(transcript.match(/Ocean light/g)).toHaveLength(2);
  await page.screenshot({ path: 'output/creative-chat.png', fullPage: true });
});

test('extract last frame downloads the final video image without a second submission', async ({
  page,
  auth,
}) => {
  const video = readFileSync('public/assets/model-pages/pottery-camera-study.mp4');
  let posts = 0;
  await page.route('**/api/playground', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    posts++;
    return route.fulfill({ body: video, contentType: 'video/mp4' });
  });
  await auth.login('/studio?model=media-video-v1&kind=video');
  const studio = page.locator('#studio');
  await studio.getByRole('textbox', { name: 'Prompt', exact: true }).fill('Turn slowly.');
  await studio.getByRole('button', { name: /^Generate/ }).click();
  const extract = studio.getByRole('button', { name: 'Extract last frame' });
  await expect(extract).toBeVisible();
  const downloading = page.waitForEvent('download');
  await extract.click();
  const file = await downloading;
  expect(file.suggestedFilename()).toBe('oneaster-last-frame.png');
  const bytes = readFileSync(await file.path());
  const comparison = await page.evaluate(
    async (source) => {
      const frame = await createImageBitmap(await (await fetch(source.png)).blob());
      const player = document.createElement('video');
      player.muted = true;
      player.preload = 'auto';
      player.style.position = 'fixed';
      player.style.inset = '0';
      document.body.append(player);
      const events = new AbortController();
      const canvas = document.createElement('canvas');
      canvas.width = frame.width;
      canvas.height = frame.height;
      const context = canvas.getContext('2d');
      function pixels(input: CanvasImageSource) {
        if (!context) throw new Error('Canvas unavailable');
        context.drawImage(input, 0, 0);
        return context.getImageData(0, 0, frame.width, frame.height).data;
      }
      try {
        const timestamp = await new Promise<number>((resolve, reject) => {
          const options = { once: true, signal: events.signal };
          player.addEventListener(
            'error',
            () => reject(new Error('Video playback failed')),
            options,
          );
          function selectFinalFrame() {
            player.requestVideoFrameCallback((_, { mediaTime }) => resolve(mediaTime));
            player.currentTime = 5.98;
          }
          player.addEventListener('loadedmetadata', selectFinalFrame, options);
          player.src = source.movie;
        });
        const actual = pixels(frame);
        const expected = pixels(player);
        let maxDifference = 0;
        for (let i = 0; i < actual.length; i++)
          maxDifference = Math.max(maxDifference, Math.abs(actual[i] - expected[i]));
        return {
          timestamp,
          fullSize: frame.width === player.videoWidth && frame.height === player.videoHeight,
          maxDifference,
        };
      } finally {
        events.abort();
        player.removeAttribute('src');
        player.load();
        player.remove();
        frame.close();
      }
    },
    {
      png: `data:image/png;base64,${bytes.toString('base64')}`,
      movie: `data:video/mp4;base64,${video.toString('base64')}`,
    },
  );
  expect(comparison.timestamp).toBeCloseTo(179 / 30, 5);
  expect(comparison.fullSize).toBe(true);
  expect(comparison.maxDifference).toBeLessThanOrEqual(3);
  expect(posts).toBe(1);
});
