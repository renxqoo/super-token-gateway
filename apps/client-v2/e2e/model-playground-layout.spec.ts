import { expect, test } from './support/auth-fixture';
import { expectPillShape } from './support/expect-pill-shape';

for (const [slug, label, operation] of [
  ['minimax-m3-1-flash', 'Message', 'text.chat'],
  ['media-image-v1', 'Prompt', 'image.generate'],
  ['media-video-v1', 'Prompt', 'video.text-to-video'],
  ['media-speech-v1', 'Text', 'audio.speech'],
] as const) {
  test(`${slug} keeps one draft input and reflects it in JSON without starting a task`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 1024 });
    const posts: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/playground')
        posts.push(request.url());
    });
    await page.goto(`/models/${slug}`);
    const trial = page.locator('#studio');
    const prompt = trial.getByRole('textbox', { name: label, exact: true });
    await prompt.fill('  Glass sculpture\nSunrise');
    const inputControl =
      operation === 'text.chat'
        ? trial.getByRole('slider', { name: 'Temperature slider' })
        : prompt;
    const pageWidth = await page.evaluate(() => document.body.clientWidth);
    const inputStart = (pageWidth - 1240) / 2 + 24 + 32;
    const bounds = await inputControl.boundingBox();
    expect(bounds?.x).toBeCloseTo(inputStart, 0);
    expect(bounds?.width).toBeCloseTo(451.33, 0);
    const results = trial.getByRole('tab', { name: 'Generation results' });
    await expect(results).toHaveAttribute('aria-selected', 'true');
    const output = trial.getByRole('region', { name: 'Generation results' });
    const rect = await output.boundingBox();
    expect(rect?.x).toBeCloseTo(inputStart + 451.33 + 32, 0);
    expect(rect?.width).toBeCloseTo(644.67, 0);
    if (operation === 'text.chat') {
      await expect(trial.getByRole('textbox', { name: 'Prompt', exact: true })).toHaveCount(0);
      const message = output.getByRole('textbox', { name: 'Message', exact: true });
      await expect(message).toHaveValue('  Glass sculpture\nSunrise');
      await expect(output.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
      await expect(trial.getByRole('button', { name: /^Run/ })).toBeEnabled();
      await message.press('Shift+Enter');
      await expect(prompt).toHaveValue('  Glass sculpture\nSunrise\n');
      await message.press('Backspace');
    }
    await trial.getByRole('button', { name: 'Input JSON' }).click();
    const json = trial.locator('pre');
    await expect(json).toBeVisible();
    expect(JSON.parse(await json.innerText())).toMatchObject({
      operation,
      prompt: '  Glass sculpture\nSunrise',
    });
    await trial.getByRole('button', { name: 'Form', exact: true }).click();
    await expect(prompt).toHaveValue('  Glass sculpture\nSunrise');
    await trial.getByRole('tab', { name: 'Parameter details' }).click();
    await expect(trial.getByRole('tabpanel', { name: 'Parameter details' })).toContainText(
      operation,
    );
    await results.click();
    await trial.getByRole('button', { name: 'Output JSON' }).click();
    await expect(output.locator('pre')).toHaveText('[]');
    await trial.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(output.locator('pre')).toHaveCount(0);
    await page.setViewportSize({ width: 375, height: 812 });
    const stacked = await output.boundingBox();
    const input = await inputControl.boundingBox();
    if (!stacked || !input) throw new Error('Both columns should be visible');
    expect(stacked.y).toBeGreaterThan(input.y + input.height);
    expect(stacked.x + stacked.width).toBeLessThanOrEqual(375);
    if (operation === 'text.chat') {
      await expect(trial.getByRole('textbox', { name: 'Prompt', exact: true })).toHaveCount(0);
      await expect(output.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(
        '  Glass sculpture\nSunrise',
      );
    }
    const overflows = await trial.evaluate((element) =>
      [...element.querySelectorAll('div')]
        .filter(
          (node) =>
            node.clientWidth > 0 &&
            node.scrollWidth > node.clientWidth + 1 &&
            getComputedStyle(node).overflowX === 'visible',
        )
        .map((node) => node.scrollWidth - node.clientWidth),
    );
    expect(overflows).toEqual([]);
    expect(posts).toEqual([]);
  });
}

test('Enter on the token limit does not submit a draft and invalid submissions remain visible from JSON', async ({
  page,
}) => {
  await page.goto('/models/minimax-m3-1-flash#studio');
  const trial = page.locator('#studio');
  const prompt = trial.getByRole('textbox', { name: 'Message', exact: true });
  await prompt.fill('A draft, not a submission');
  const tokens = trial.getByRole('spinbutton', { name: 'Max output tokens' });
  await tokens.fill('100');
  await tokens.press('Enter');
  await expect(tokens).toBeFocused();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await tokens.fill('4097');
  await trial.getByRole('button', { name: 'Output JSON' }).click();
  await trial.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(trial.getByRole('status')).toContainText('Check the prompt');
  await expect(prompt).toHaveValue('A draft, not a submission');
});

test('production playground and section tabs retain a pill shape on all four corners', async ({
  page,
}) => {
  await page.goto('/models/minimax-m3-1-flash');
  const results = page.locator('#studio').getByRole('tab', { name: 'Generation results' });
  await expectPillShape(results);
  await expectPillShape(page.locator('nav a[href="#studio"]'));
});

test('the narrow first and last frame mode keeps its label visible and requires both frames', async ({
  page,
  auth,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await auth.login('/models/media-video-v1#studio');
  const trial = page.locator('#studio');
  await trial.getByRole('textbox', { name: 'Prompt', exact: true }).fill('A continuous shot');
  await trial.getByRole('button', { name: 'First & Last Frame' }).click();
  const label = trial.getByText('First & Last Frame', { exact: true }).filter({ visible: true });
  await expect(label).toBeVisible();
  expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  const generate = trial.getByRole('button', { name: /^Generate/ });
  const first = trial.getByRole('group', { name: 'Start Image' });
  const last = trial.getByRole('group', { name: 'End Frame' });
  const file = 'src/modules/models/testing/showcase/reference.png';
  await first.locator('input[type=file]').setInputFiles(file);
  await expect(first.getByRole('img')).toBeVisible();
  await expect(generate).toBeDisabled();
  await trial.getByRole('button', { name: 'Image to video' }).click();
  await expect(generate).toBeEnabled();
  await trial.getByRole('button', { name: 'First & Last Frame' }).click();
  await expect(generate).toBeDisabled();
  await last.locator('input[type=file]').setInputFiles(file);
  await expect(last.getByRole('img')).toBeVisible();
  await expect(generate).toBeEnabled();
  await trial.getByRole('button', { name: 'Input JSON' }).click();
  const input = JSON.parse(await trial.locator('pre').innerText());
  expect(input.operation).toBe('video.image-to-video');
  expect(input.files).toHaveLength(2);
  await trial.getByRole('button', { name: 'Form', exact: true }).click();
  await trial.getByRole('button', { name: 'Text to video' }).click();
  await trial.getByRole('button', { name: 'Input JSON' }).click();
  expect(JSON.parse(await trial.locator('pre').innerText())).not.toHaveProperty('files');
});

test('the image detail link keeps the selected model and creation mode', async ({ page }) => {
  await page.goto('/models/media-image-v1');
  const link = page.getByRole('link', { name: /Open in Creative Hub/ });
  await expect(link).toHaveAttribute('href', '/create?model=media-image-v1&kind=image');
  await link.click();
  await expect(page).toHaveURL('/create?model=media-image-v1&kind=image');
  await expect(page.getByRole('textbox', { name: 'Prompt', exact: true })).toBeVisible();
});

test('the floating back-to-top button stays clear of the mobile Playground and returns below it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 700 });
  await page.goto('/models/media-speech-v1#studio');
  const action = page.locator('#studio').getByRole('button', { name: /^Generate/ });
  await expect(action).toBeVisible();
  await action.evaluate((element) =>
    window.scrollBy({
      top:
        element.getBoundingClientRect().top + element.clientHeight / 2 - window.innerHeight + 116,
      behavior: 'instant',
    }),
  );
  await expect.poll(() => page.evaluate(() => window.scrollY >= window.innerHeight)).toBe(true);
  await expect(page.locator('nav a[href="#studio"]')).toHaveAttribute('aria-current', 'location');
  const back = page.getByRole('button', { name: 'Back to top', exact: true });
  await expect(back).toBeHidden();
  await page.evaluate(() =>
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }),
  );
  await expect(back).toBeVisible();
});

test('Run starts a chat and Enter continues it with live usage in the results panel', async ({
  page,
  auth,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await auth.login('/models/minimax-m3-1-flash#studio');
  const trial = page.locator('#studio');
  const message = trial.getByRole('textbox', { name: 'Message', exact: true });
  const log = trial.getByRole('log');
  await message.fill('Start from the chat');
  await expect(trial.getByText(/TTFT/)).toHaveCount(0);
  await expect(trial.getByText('— tokens', { exact: true })).toHaveCount(0);
  const entries = await trial.evaluateHandle((root) => {
    const offsets: number[] = [];
    root.addEventListener('transitionrun', (event) => {
      const bar = event.target;
      if (!(bar instanceof HTMLElement) || !bar.textContent.includes('TTFT')) return;
      if (!(event instanceof TransitionEvent) || event.propertyName !== 'translate') return;
      for (const animation of bar.getAnimations()) {
        if (!(animation.effect instanceof KeyframeEffect)) continue;
        const start = animation.effect.getKeyframes()[0]?.translate;
        if (typeof start === 'string') offsets.push(parseFloat(start.split(' ')[1]));
      }
    });
    return offsets;
  });
  await trial.getByRole('button', { name: /^Run/ }).click();
  await expect(log).toContainText('这是流式回复：Start from the chat');
  await expect(trial.getByText('46 tokens', { exact: true })).toBeVisible();
  await expect(trial.getByText(/^\d+\.\d{2}s TTFT$/)).toBeVisible();
  await expect(trial.getByText('200 OK', { exact: true })).toBeVisible();
  await expect.poll(async () => (await entries.jsonValue())[0]).toBeGreaterThan(0);
  await expect(message).toHaveValue('');
  await message.fill('Continue in the chat');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await message.press('Enter');
  await expect(log).toContainText('这是流式回复：Continue in the chat');
  await expect(log).toContainText('这是流式回复：Start from the chat');
  await expect(log.getByRole('button', { name: 'Edit message' })).toHaveCount(2);
  await expect(message).toHaveValue('');
  await expect(trial.getByText(/^\d+\.\d{2}s TTFT$/)).toBeVisible();
  expect(await entries.jsonValue()).toHaveLength(1);
});

test('showing usage after a long streamed reply keeps its last line in view', async ({
  page,
  auth,
}) => {
  await auth.login('/models/minimax-m3-1-flash#studio');
  const trial = page.locator('#studio');
  const log = trial.getByRole('log');
  await trial.getByRole('textbox', { name: 'Message', exact: true }).fill('[studio-scroll]');
  await trial.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(log).toContainText('Studio fixture scroll line 30');
  await expect(trial.getByText('46 tokens', { exact: true })).toBeVisible();
  expect(await log.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await expect
    .poll(() => log.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
    .toBeLessThanOrEqual(1);
});

test('the temperature handle stays round on the production page instead of a diagonal sliver', async ({
  page,
}) => {
  await page.goto('/models/minimax-m3-1-flash#studio');
  const slider = page.getByRole('slider', { name: 'Temperature slider' });
  await expect(slider).toBeVisible();
  const bytes = await slider.screenshot({ animations: 'disabled', scale: 'css' });
  const quadrants = await page.evaluate(async (data) => {
    const image = await createImageBitmap(new Blob([new Uint8Array(data)], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas unavailable');
    context.drawImage(image, 0, 0);
    image.close();
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const dots: [number, number][] = [];
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 1] < 60 && pixels[i + 2] < 80)
        dots.push([(i / 4) % canvas.width, Math.floor(i / 4 / canvas.width)]);
    }
    const xs = dots.map(([x]) => x);
    const ys = dots.map(([, y]) => y);
    const centerX = (Math.min(...xs) + Math.max(...xs)) / 2;
    const centerY = (Math.min(...ys) + Math.max(...ys)) / 2;
    const counts = [0, 0, 0, 0];
    for (const [x, y] of dots) counts[(x > centerX ? 1 : 0) + (y > centerY ? 2 : 0)]++;
    return counts;
  }, Array.from(bytes));
  expect(Math.min(...quadrants)).toBeGreaterThan(Math.max(...quadrants) * 0.65);
});

test('closing login after Run restores focus to Run and keeps the chat draft', async ({ page }) => {
  await page.goto('/models/minimax-m3-1-flash#studio');
  const trial = page.locator('#studio');
  const message = trial.getByRole('textbox', { name: 'Message', exact: true });
  const run = trial.getByRole('button', { name: /^Run/ });
  await message.fill('Keep this draft');
  await run.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(run).toBeFocused({ timeout: 3000 });
  await expect(message).toHaveValue('Keep this draft');
});
