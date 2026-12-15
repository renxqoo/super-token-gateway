import { test, expect } from './support/auth-fixture';

test('authenticated audio history details restore complete inputs without a paid submission and permission loss hides them', async ({
  page,
  auth,
}) => {
  await auth.login('/models/media-speech-v1#studio');
  const detail = {
    id: 'saved_voice',
    request_id: 'saved_voice',
    model: 'voice/model',
    kind: 'audio',
    source: 'playground',
    operation: 'audio.speech',
    status: 'succeeded',
    created_at: 1_800_000_000,
    updated_at: 1_800_000_005,
    task_id: null,
    prompt_excerpt: 'Saved voice excerpt',
    input_available: true,
    failure: null,
    artifacts: [],
    input: {
      prompt: 'Complete saved voice prompt',
      settings: { voice: 'ash' },
      reference_assets: [],
    },
  };
  let denied = false;
  let posts = 0;
  let details = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/playground')
      posts++;
  });
  await page.route('**/api/playground/generations**', async (route) => {
    const request = route.request();
    expect(request.method()).toBe('GET');
    expect(request.headers()['x-oneaster-owner-id']).toBeTruthy();
    if (denied)
      return route.fulfill({
        status: 403,
        json: { error: { code: 'playground_history_unavailable' } },
      });
    if (new URL(request.url()).pathname.endsWith('/saved_voice')) {
      details++;
      return route.fulfill({ json: detail });
    }
    const { input: _input, ...summary } = detail;
    return route.fulfill({ json: { items: [summary], next_cursor: null } });
  });
  const studio = page.locator('#studio');
  await studio.getByRole('tab', { name: 'Task history' }).click();
  await expect(studio.getByText('Saved voice excerpt')).toBeVisible();
  await studio.getByRole('button', { name: 'Generation details' }).click();
  const dialog = page.getByRole('dialog', { name: 'Generation details' });
  await expect(dialog.getByText('Complete saved voice prompt')).toBeVisible();
  const initialDetails = details;
  await dialog.getByRole('button', { name: 'Reuse inputs' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(studio.getByRole('textbox', { name: 'Text', exact: true })).toHaveValue(
    'Complete saved voice prompt',
  );
  await expect(studio.getByRole('combobox', { name: 'Voice', exact: true })).toHaveValue('ash');
  await studio.getByRole('tab', { name: 'Task history' }).click();
  await studio.getByRole('button', { name: 'Generation details' }).click();
  await expect(dialog.getByText('Complete saved voice prompt')).toBeVisible();
  expect(initialDetails).toBeGreaterThan(0);
  expect(details).toBe(initialDetails);
  denied = true;
  await dialog.getByRole('button', { name: 'Refresh history' }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(dialog.getByText('Complete saved voice prompt')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Reuse inputs' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  expect(posts).toBe(0);
});
