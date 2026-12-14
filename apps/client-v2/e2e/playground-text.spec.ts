import type { Page } from '@playwright/test';
import { test, expect } from './support/auth-fixture';
import { signOutForTest } from './support/sign-out-for-test';

const path = '/models/minimax-m3-1-flash#studio';
async function records(page: Page) {
  return page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oneaster-account');
      request.addEventListener('success', () => resolve(request.result));
      request.addEventListener('error', () => reject(request.error));
    });
    try {
      return await new Promise<unknown[]>((resolve, reject) => {
        const request = database.transaction('private-state').objectStore('private-state').getAll();
        request.addEventListener('success', () => resolve(request.result));
        request.addEventListener('error', () => reject(request.error));
      });
    } finally {
      database.close();
    }
  });
}
function isPlaygroundReplay(url: URL) {
  return url.pathname === '/api/playground' && url.searchParams.get('result') === '1';
}
async function send(page: Page, text: string) {
  const trial = page.locator('#studio');
  await trial.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
  await trial.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(trial.getByRole('log')).toContainText(`这是流式回复：${text}`);
  await expect(trial.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
}

test('text settings stay editable and survive reload without a reset action', async ({
  page,
  auth,
}) => {
  await auth.login(path);
  const trial = page.locator('#studio');
  const systemPrompt = trial.getByRole('textbox', { name: 'System prompt', exact: true });
  const tokenLimit = trial.getByRole('spinbutton', { name: 'Max output tokens' });
  await expect(trial.getByRole('button', { name: 'Reset settings', exact: true })).toHaveCount(0);
  await expect(tokenLimit).toHaveValue('4096');
  await expect(systemPrompt).toBeHidden();
  await trial.getByText('System prompt', { exact: true }).click();
  await systemPrompt.fill('Keep customized instructions');
  await tokenLimit.fill('1000');
  await expect
    .poll(async () => JSON.stringify(await records(page)))
    .toContain('"maxOutputTokens":"1000"');
  await page.reload();
  await expect(systemPrompt).toHaveValue('Keep customized instructions');
  await expect(tokenLimit).toHaveValue('1000');
  await expect(trial.getByRole('button', { name: 'Reset settings', exact: true })).toHaveCount(0);
});

test('21 turns keep the latest 20, preserve settings and draft after reopen, and edit discards later branches', async ({
  page,
  auth,
}) => {
  test.setTimeout(60000);
  await auth.login(path);
  const trial = page.locator('#studio');
  const submissions: Record<string, unknown>[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/playground')
      submissions.push(request.postDataJSON());
  });
  await trial.getByText('System prompt', { exact: true }).click();
  await trial
    .getByRole('textbox', { name: 'System prompt', exact: true })
    .fill('Keep this system instruction');
  await trial.getByRole('spinbutton', { name: 'Max output tokens' }).fill('1000');
  for (let index = 1; index <= 21; index++) await send(page, `Turn(${index})`);
  expect(submissions).toHaveLength(21);
  expect(submissions[20]).toMatchObject({
    systemPrompt: 'Keep this system instruction',
    settings: { maxOutputTokens: 1000 },
    messages: expect.arrayContaining([
      { role: 'user', content: 'Turn(2)' },
      { role: 'user', content: 'Turn(21)' },
    ]),
  });
  expect(submissions[20].messages).toHaveLength(39);
  expect(JSON.stringify(submissions[20].messages)).not.toContain('Turn(1)');
  await expect(trial.getByRole('log')).not.toContainText('Turn(1)');
  await trial.getByRole('textbox', { name: 'Message', exact: true }).fill('Unsent draft');
  await expect.poll(async () => JSON.stringify(await records(page))).toContain('Unsent draft');
  const saved = JSON.stringify(await records(page));
  expect(saved.includes('Turn(1)')).toBe(false);
  expect(saved.includes('这是流式回复：Turn(1)')).toBe(false);
  expect(saved).toContain('Turn(2)');
  expect(saved).toContain('这是流式回复：Turn(21)');
  expect(saved.includes('"payload":')).toBe(false);
  expect(saved.split('Keep this system instruction')).toHaveLength(2);
  await page.evaluate(async (payload) => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oneaster-account');
      request.addEventListener('success', () => resolve(request.result));
      request.addEventListener('error', () => reject(request.error));
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = database.transaction('private-state', 'readwrite');
        const store = tx.objectStore('private-state');
        const request = store.getAll();
        request.addEventListener('success', () => {
          for (const item of request.result) {
            const record: unknown = item;
            if (
              !record ||
              typeof record !== 'object' ||
              !('value' in record) ||
              !record.value ||
              typeof record.value !== 'object' ||
              !('requests' in record.value) ||
              !Array.isArray(record.value.requests)
            )
              continue;
            const first: unknown = record.value.requests[0];
            if (
              !first ||
              typeof first !== 'object' ||
              !('original' in first) ||
              !first.original ||
              typeof first.original !== 'object'
            )
              continue;
            Object.assign(record.value, { schemaVersion: 1 });
            Object.assign(first.original, { payload });
            store.put(record);
          }
        });
        tx.addEventListener('complete', () => resolve());
        tx.addEventListener('error', () => reject(tx.error));
      });
    } finally {
      database.close();
    }
  }, JSON.stringify(submissions[1]));
  await page.goto('/models/media-image-v1#studio');
  await page.goto(path);
  await expect(trial.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(
    'Unsent draft',
  );
  await expect(trial.getByRole('textbox', { name: 'System prompt', exact: true })).toHaveValue(
    'Keep this system instruction',
  );
  await expect(trial.getByRole('spinbutton', { name: 'Max output tokens' })).toHaveValue('1000');
  await expect(trial.getByRole('button', { name: 'Edit message' })).toHaveCount(20);
  await expect.poll(async () => JSON.stringify(await records(page))).not.toContain('Turn(1)');
  await trial.getByRole('button', { name: 'Edit message' }).nth(18).click();
  await expect(trial.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(
    'Turn(20)',
  );
  await expect(trial.getByRole('log')).not.toContainText('Turn(21)');
  await send(page, 'Edited turn');
  expect(JSON.stringify(submissions.at(-1))).not.toContain('Turn(21)');
  const beforeRegenerate = submissions.length;
  await trial.getByRole('button', { name: 'Regenerate response' }).click();
  await expect.poll(() => submissions.length).toBe(beforeRegenerate + 1);
  await expect(trial.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
  await trial.getByRole('button', { name: 'New chat' }).click();
  await expect(trial.getByRole('log')).not.toContainText('Edited turn');
  await expect.poll(async () => JSON.stringify(await records(page))).not.toContain('Edited turn');
  await page.reload();
  await expect(trial.getByRole('log')).not.toContainText('Edited turn');
});

test('same account separates model IDs, shares locale views, and logout deletes all stored chat data', async ({
  page,
  auth,
}) => {
  await auth.login(path);
  await send(page, 'Private first model conversation');
  const draft = page.locator('#studio').getByRole('textbox', { name: 'Message', exact: true });
  await draft.fill('First model draft');
  await expect.poll(async () => JSON.stringify(await records(page))).toContain('First model draft');
  await page.goto('/models/demo-lyra-text-v1#studio');
  const otherDraft = page.locator('#studio').getByRole('textbox', { name: 'Message', exact: true });
  await expect(otherDraft).toHaveValue('');
  await expect(page.locator('#studio').getByRole('log')).not.toContainText(
    'Private first model conversation',
  );
  await otherDraft.fill('Second model draft');
  await expect
    .poll(async () => JSON.stringify(await records(page)))
    .toContain('Second model draft');
  await page.goto('/zh/models/minimax-m3-1-flash#studio');
  await expect(
    page.locator('#studio').getByRole('textbox', { name: '消息', exact: true }),
  ).toHaveValue('First model draft');
  await page.goto(path);
  await expect(draft).toHaveValue('First model draft');
  await expect(page.locator('#studio').getByRole('log')).toContainText(
    'Private first model conversation',
  );
  await signOutForTest(page);
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login(?:\?|$)/);
  await expect.poll(async () => records(page)).toEqual([]);
  await auth.login(path);
  await expect(draft).toHaveValue('');
  await expect(page.locator('#studio').getByRole('log')).not.toContainText(
    'Private first model conversation',
  );
});

test('blocked IndexedDB keeps the current chat usable and reports that history cannot be saved', async ({
  page,
  auth,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', {
      get() {
        throw new Error('Browser storage blocked');
      },
    });
  });
  await auth.login(path);
  await expect(page.locator('#studio').getByRole('status')).toContainText(
    'Chat history cannot be saved',
  );
  await send(page, 'Continue without browser persistence');
});

test('an older tab cannot overwrite a newer saved draft for the same model', async ({
  page,
  context,
  auth,
}) => {
  await auth.login(path);
  const draft = page.locator('#studio').getByRole('textbox', { name: 'Message', exact: true });
  await draft.fill('Initial shared draft');
  await expect
    .poll(async () => JSON.stringify(await records(page)))
    .toContain('Initial shared draft');
  const other = await context.newPage();
  try {
    await other.goto(path);
    const staleDraft = other
      .locator('#studio')
      .getByRole('textbox', { name: 'Message', exact: true });
    await expect(staleDraft).toHaveValue('Initial shared draft');
    await draft.fill('Newer authoritative draft');
    await expect
      .poll(async () => JSON.stringify(await records(page)))
      .toContain('Newer authoritative draft');
    await staleDraft.fill('Stale overwrite attempt');
    await expect(other.locator('#studio').getByRole('status')).toContainText(
      'This conversation changed in another tab',
    );
    expect(JSON.stringify(await records(page))).not.toContain('Stale overwrite attempt');
    await other.reload();
    await expect(staleDraft).toHaveValue('Newer authoritative draft');
  } finally {
    await other.close();
  }
});

test('same model records from a different owner or issuer never restore into the signed in account', async ({
  page,
  auth,
}) => {
  await auth.login(path);
  const draft = page.locator('#studio').getByRole('textbox', { name: 'Message', exact: true });
  await draft.fill('Own isolated draft');
  await expect
    .poll(async () => JSON.stringify(await records(page)))
    .toContain('Own isolated draft');
  const stored = await records(page);
  const record = stored.find(
    (
      value,
    ): value is {
      key: string[];
      owner: string;
      value: { conversationId: string; draft: string };
      revision: number;
    } => {
      if (
        !value ||
        typeof value !== 'object' ||
        !('key' in value) ||
        !Array.isArray(value.key) ||
        !('value' in value) ||
        !value.value ||
        typeof value.value !== 'object'
      )
        return false;
      return (
        'conversationId' in value.value &&
        typeof value.value.conversationId === 'string' &&
        'draft' in value.value &&
        value.value.draft === 'Own isolated draft'
      );
    },
  );
  if (!record) throw new Error('Expected saved conversation');
  const [issuer, owner, ...suffix] = record.key;
  const foreign = [
    [issuer, '999999999999999'],
    ['https://foreign.example', owner],
  ].flatMap(([otherIssuer, otherOwner]) => [
    {
      ...record,
      key: [otherIssuer, otherOwner, ...suffix],
      owner: JSON.stringify([otherIssuer, otherOwner]),
      value: { ...record.value, draft: 'Foreign private draft' },
    },
    {
      ...record,
      key: [otherIssuer, otherOwner, ...suffix.slice(0, -1), 'active'],
      owner: JSON.stringify([otherIssuer, otherOwner]),
      value: record.value.conversationId,
    },
  ]);
  await page.evaluate(async (items) => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oneaster-account');
      request.addEventListener('success', () => resolve(request.result));
      request.addEventListener('error', () => reject(request.error));
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = database.transaction('private-state', 'readwrite');
        for (const item of items) tx.objectStore('private-state').put(item);
        tx.addEventListener('complete', () => resolve());
        tx.addEventListener('error', () => reject(tx.error));
      });
    } finally {
      database.close();
    }
  }, foreign);
  await page.reload();
  await expect(draft).toHaveValue('Own isolated draft');
  await expect
    .poll(async () => JSON.stringify(await records(page)))
    .not.toContain('Foreign private draft');
});

test('refresh preserves 20 completed turns plus pending metadata and recovers the lost reply without another POST', async ({
  page,
  auth,
}) => {
  test.setTimeout(90000);
  await auth.login(path);
  const submitted: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/playground')
      submitted.push(request.headers()['idempotency-key']);
  });
  for (let index = 1; index <= 21; index++) await send(page, `Retained(${index})`);
  const recovered = Promise.withResolvers<void>();
  await page.route('**/api/playground?**', async (route) => {
    if (new URL(route.request().url()).searchParams.get('result') === '1') await recovered.promise;
    await route.continue();
  });
  const intercepted = Promise.withResolvers<void>();
  await page.route('**/api/playground', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await route.fetch();
    intercepted.resolve();
    await route.abort();
  });
  const trial = page.locator('#studio');
  await trial
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('Original recoverable question');
  await trial.getByRole('button', { name: 'Send', exact: true }).click();
  await intercepted.promise;
  await expect
    .poll(async () => JSON.stringify(await records(page)))
    .toContain('Original recoverable question');
  try {
    await page.reload();
    await expect(trial.getByRole('log')).toContainText('Retained(2)');
    await expect(trial.getByRole('log')).toContainText('Retained(21)');
    await expect(trial.getByRole('log')).toContainText('Original recoverable question');
    await expect
      .poll(async () => {
        const saved = (await records(page)).find(
          (item): item is { value: { messages: unknown[]; requests: { unfinished: boolean }[] } } =>
            !!item &&
            typeof item === 'object' &&
            'value' in item &&
            !!item.value &&
            typeof item.value === 'object' &&
            'messages' in item.value,
        );
        return saved
          ? [
              saved.value.messages.length,
              saved.value.requests.length,
              saved.value.requests.filter((request) => !request.unfinished).length,
            ]
          : [];
      })
      .toEqual([41, 21, 20]);
    const saved = JSON.stringify(await records(page));
    expect(saved.includes('Retained(1)')).toBe(false);
    expect(saved.includes('这是流式回复：Retained(1)')).toBe(false);
    expect(saved.includes('"payload":')).toBe(false);
    expect(submitted).toHaveLength(22);
    recovered.resolve();
    await expect(trial.getByRole('log')).toContainText(
      '这是流式回复：Original recoverable question',
    );
    await expect(trial.getByRole('button', { name: 'Edit message' })).toHaveCount(20);
    await expect(trial.getByRole('log')).not.toContainText('Retained(2)');
    expect(submitted).toHaveLength(22);
  } finally {
    recovered.resolve();
  }
});

test('an interrupted automatic replay is visible and stays out of the next request', async ({
  page,
  auth,
}) => {
  await auth.login(path);
  const trial = page.locator('#studio');
  await send(page, 'Earlier complete question');
  const submissions: { messages: { role: string; content: string }[] }[] = [];
  const queryMethods: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname !== '/api/playground') return;
    if (request.method() === 'POST') submissions.push(request.postDataJSON());
    else queryMethods.push(request.method());
  });
  await page.route('**/api/playground', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    await response.body();
    await route.abort();
  });
  await page.route(
    (url) => url.pathname === '/api/playground' && url.searchParams.get('result') === '1',
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        headers: { ...response.headers(), 'X-OneAster-Recovery-Complete': 'false' },
      });
    },
  );
  await send(page, 'Interrupted question');
  await expect(trial.getByRole('status').filter({ hasText: 'Result unknown' })).toBeVisible();
  await expect(trial.getByRole('alert')).toHaveCount(0);
  await expect(
    trial.getByRole('button', { name: 'Check original request', exact: true }),
  ).toHaveCount(0);
  await expect.poll(async () => JSON.stringify(await records(page))).toContain('"unfinished":true');
  expect(submissions).toHaveLength(1);
  expect(queryMethods).toEqual(['GET', 'GET']);
  await page.unroute('**/api/playground');
  await send(page, 'Next question');
  expect(submissions).toHaveLength(2);
  expect(submissions[1].messages).toEqual([
    { role: 'user', content: 'Earlier complete question' },
    { role: 'assistant', content: '你好，这是流式回复：Earlier complete question' },
    { role: 'user', content: 'Next question' },
  ]);
});

test('a native Core stream error shows an alert and keeps the partial reply', async ({
  page,
  auth,
}) => {
  await auth.login(path);
  const trial = page.locator('#studio');
  const posts: string[] = [];
  const discardedWallet: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).searchParams.get('wallet') === '1')
      discardedWallet.push(request.url());
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/playground')
      posts.push(request.url());
  });
  await trial
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('Error [studio-core-error]');
  await trial.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(trial.getByRole('log')).toContainText('你好，');
  const alert = trial.getByRole('alert');
  await expect(alert).toBeVisible();
  await expect(trial.getByRole('log')).not.toContainText('PRIVATE_CORE_STREAM_DETAILS');
  await expect(trial.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
  await expect(alert).toBeVisible();
  await expect(trial.getByRole('log')).toContainText('你好，');
  expect(posts).toHaveLength(1);
  expect(discardedWallet).toHaveLength(0);
});

test('Core failed status still shows an error after the saved response expires', async ({
  page,
  auth,
}) => {
  await auth.login(path);
  const trial = page.locator('#studio');
  const reads: string[] = [];
  const discardedWallet: string[] = [];
  let posts = 0;
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname !== '/api/playground') return;
    if (url.searchParams.get('wallet') === '1') discardedWallet.push(request.url());
    if (request.method() === 'POST') posts++;
  });
  await page.route('**/api/playground**', async (route) => {
    if (route.request().method() === 'POST') return route.continue();
    reads.push(route.request().url());
    const response = await route.fetch();
    const snapshot = await response.json();
    await route.fulfill({ response, json: { ...snapshot, result_available: false } });
  });
  await trial
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('Error [playground-wallet-quota]');
  await trial.getByRole('button', { name: 'Send', exact: true }).click();
  const alert = trial.getByRole('alert');
  await expect(alert).toBeVisible();
  await expect.poll(async () => JSON.stringify(await records(page))).toContain('"unfinished":true');
  await page.reload();
  await expect(alert).toBeVisible();
  await expect(trial.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
  expect(reads).toHaveLength(1);
  expect(new URL(reads[0]).searchParams.has('result')).toBe(false);
  expect(discardedWallet).toHaveLength(0);
  expect(posts).toBe(1);
});

test('a Core rate-limit response is visible without exposing supplier details', async ({
  page,
  auth,
}) => {
  await auth.login(path);
  const trial = page.locator('#studio');
  await trial
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('Limit [studio-core-rate-limit]');
  await trial.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(trial.getByRole('alert')).toBeVisible();
  await expect(trial.getByRole('alert')).not.toContainText('PRIVATE_SUPPLIER_DETAILS');
});

test('refreshing after stopping chat recovers the full reply from the original generation', async ({
  page,
  auth,
}) => {
  await auth.login(path);
  const trial = page.locator('#studio');
  const prompt = 'Finish this reply after I stop waiting [studio-delayed-reply]';
  let submissions = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/playground')
      submissions += 1;
  });
  await trial.getByRole('textbox', { name: 'Message', exact: true }).fill(prompt);
  await trial.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(trial.getByRole('log').getByText('你好，', { exact: true })).toBeVisible();
  await trial.getByRole('button', { name: 'Stop waiting', exact: true }).click();
  await expect(trial.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
  await expect.poll(async () => JSON.stringify(await records(page))).toContain('"unfinished":true');
  await page.reload();
  await expect(trial.getByRole('log')).toContainText(`这是流式回复：${prompt}`);
  expect(submissions).toBe(1);
});

test('stopped partial never replaces a completed turn when a new question completes and the browser refreshes', async ({
  page,
  auth,
}) => {
  test.setTimeout(90000);
  await auth.login(path);
  const trial = page.locator('#studio');
  const submissions: { messages: { role: string; content: string }[] }[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/playground')
      submissions.push(request.postDataJSON());
  });
  for (let index = 1; index <= 20; index++) await send(page, `Complete(${index})`);
  await trial
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('Stopped question [studio-hold]');
  await trial.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(trial.getByRole('log').getByText('你好，', { exact: true })).toBeVisible();
  await trial.getByRole('button', { name: 'Stop waiting', exact: true }).click();
  await expect(trial.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
  await expect
    .poll(async () => {
      const saved = (await records(page)).find(
        (item): item is { value: { messages: unknown[]; requests: { unfinished: boolean }[] } } =>
          !!item &&
          typeof item === 'object' &&
          'value' in item &&
          !!item.value &&
          typeof item.value === 'object' &&
          'messages' in item.value,
      );
      return saved
        ? [
            saved.value.messages.length,
            saved.value.requests.filter((request) => !request.unfinished).length,
          ]
        : [];
    })
    .toEqual([42, 20]);
  await send(page, 'New completed question');
  expect(submissions).toHaveLength(22);
  expect(submissions[21].messages).toHaveLength(39);
  expect(submissions[21].messages[0]).toEqual({ role: 'user', content: 'Complete(2)' });
  expect(submissions[21].messages.at(-1)).toEqual({
    role: 'user',
    content: 'New completed question',
  });
  expect(JSON.stringify(submissions[21])).not.toContain('Stopped question');
  await expect
    .poll(async () => {
      const saved = (await records(page)).find(
        (item): item is { value: { messages: unknown[]; requests: { unfinished: boolean }[] } } =>
          !!item &&
          typeof item === 'object' &&
          'value' in item &&
          !!item.value &&
          typeof item.value === 'object' &&
          'messages' in item.value,
      );
      return saved
        ? [
            saved.value.messages.length,
            saved.value.requests.length,
            saved.value.requests.filter((request) => !request.unfinished).length,
          ]
        : [];
    })
    .toEqual([40, 20, 20]);
  const serialized = JSON.stringify(await records(page));
  expect(serialized).not.toContain('Complete(1)');
  expect(serialized).not.toContain('Stopped question');
  expect(serialized).toContain('Complete(2)');
  expect(serialized).toContain('Complete(20)');
  await page.reload();
  await expect(trial.getByRole('button', { name: 'Edit message' })).toHaveCount(20);
  await expect(trial.getByRole('log')).toContainText('Complete(2)');
  await expect(trial.getByRole('log')).toContainText('Complete(20)');
  await expect(trial.getByRole('log')).toContainText('New completed question');
  await expect(trial.getByRole('log')).not.toContainText('Stopped question');
  expect(submissions).toHaveLength(22);
});

test('a Core-completed reply with an unfamiliar finish reason survives refresh and is reused as context', async ({
  page,
  auth,
}) => {
  test.setTimeout(90000);
  await auth.login(path);
  const submitted: string[] = [];
  const recovered: string[] = [];
  const recoveredContext: { role: string; content: string }[][] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname !== '/api/playground') return;
    if (request.method() === 'POST') {
      submitted.push(request.headers()['idempotency-key']);
      recoveredContext.push(request.postDataJSON().messages);
    }
    if (request.method() === 'GET' && url.searchParams.get('result') === '1')
      recovered.push(request.url());
  });
  for (let index = 1; index <= 20; index++) await send(page, `Retained complete(${index})`);
  const trial = page.locator('#studio');
  let replayBody = '';
  await page.route(
    isPlaygroundReplay,
    async (route) => {
      const response = await route.fetch();
      replayBody = await response.text();
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  const captured = page.waitForResponse((response) => isPlaygroundReplay(new URL(response.url())));
  await send(page, 'Core-completed question [studio-other]');
  const replayed = await captured;
  expect(replayed.headers()['x-oneaster-recovery-complete']).toBe('true');
  expect(replayBody).toContain('"finishReason":"other"');
  const savedState = async () => {
    const saved = (await records(page)).find(
      (
        item,
      ): item is {
        value: {
          messages: unknown[];
          pending: { original: { intentId: string }; unfinished: boolean };
          requests: { unfinished: boolean }[];
        };
      } =>
        !!item &&
        typeof item === 'object' &&
        'value' in item &&
        !!item.value &&
        typeof item.value === 'object' &&
        'messages' in item.value,
    );
    return saved
      ? [
          saved.value.messages.length,
          saved.value.requests.filter((request) => !request.unfinished).length,
          saved.value.pending.unfinished,
          saved.value.pending.original.intentId,
        ]
      : [];
  };
  await expect.poll(savedState).toEqual([40, 20, false, submitted[20]]);
  await expect(trial.getByRole('alert')).toHaveCount(0);
  await page.reload();
  await expect.poll(savedState).toEqual([40, 20, false, submitted[20]]);
  await expect(trial.getByRole('log')).not.toContainText('Retained complete(1)');
  await expect(trial.getByRole('log')).toContainText('Retained complete(20)');
  await expect(trial.getByRole('log')).toContainText(
    '这是流式回复：Core-completed question [studio-other]',
  );
  await expect(trial.getByRole('button', { name: 'Edit message' })).toHaveCount(20);
  expect(submitted).toHaveLength(21);
  expect(recovered).toHaveLength(1);
  await send(page, 'Follow-up on Core-completed reply');
  expect(recoveredContext.at(-1)?.slice(-3)).toEqual([
    { role: 'user', content: 'Core-completed question [studio-other]' },
    { role: 'assistant', content: '你好，这是流式回复：Core-completed question [studio-other]' },
    { role: 'user', content: 'Follow-up on Core-completed reply' },
  ]);
});

for (const [marker, expectedStatus, code] of [
  ['supplier', 503, 'unavailable'],
  ['wallet', 403, 'balance'],
  ['key', 403, 'keyQuota'],
] as const) {
  test(`quota failure ${marker} preserves original request without another generation`, async ({
    page,
    auth,
  }) => {
    await auth.login(path);
    const trial = page.locator('#studio');
    const sent = `Hello [playground-${marker}-quota]`;
    const posts: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/playground')
        posts.push(request.postData() ?? '');
    });
    await trial.getByRole('textbox', { name: 'Message', exact: true }).fill(sent);
    const responsePromise = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/playground' &&
        response.request().method() === 'POST',
    );
    await trial.getByRole('button', { name: 'Send', exact: true }).click();
    const response = await responsePromise;
    expect(response.status()).toBe(expectedStatus);
    expect(response.headers()['x-oneaster-playground-error']).toBe(code);
    expect(response.headers()['x-oneaster-request-id']).toBeTruthy();
    await expect(trial.getByRole('alert')).toBeVisible();
    await expect(trial.getByRole('alert')).not.toContainText('PRIVATE_SUPPLIER_DETAILS');
    if (marker === 'wallet')
      await expect(trial.getByRole('alert')).toContainText('Insufficient balance.');
    else await expect(trial.getByRole('alert')).not.toContainText('recharge');
    await expect(
      trial.getByRole('button', { name: 'Check original request', exact: true }),
    ).toHaveCount(0);
    await expect(trial.getByRole('button', { name: 'Reuse last prompt', exact: true })).toHaveCount(
      0,
    );
    await expect(trial.getByRole('button', { name: 'Edit message', exact: true })).toBeVisible();
    await expect(trial.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(sent);
    await expect
      .poll(async () => JSON.stringify(await records(page)))
      .toContain('"unfinished":true');
    const recoveredPromise = page.waitForResponse((value) => {
      const url = new URL(value.url());
      return url.pathname === '/api/playground' && url.searchParams.get('result') === '1';
    });
    await page.reload();
    const recovered = await recoveredPromise;
    expect(recovered.status()).toBe(expectedStatus);
    expect(recovered.headers()['x-oneaster-playground-error']).toBe(code);
    expect(recovered.headers()['x-oneaster-request-id']).toBe(
      response.headers()['x-oneaster-request-id'],
    );
    await expect(trial.getByRole('alert')).toBeVisible();
    expect(posts).toHaveLength(1);
  });
}
