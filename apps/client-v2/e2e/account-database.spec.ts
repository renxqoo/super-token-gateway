import { resolve as resolvePath } from 'node:path';
import { execFileSync } from 'node:child_process';
import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from './support/browser-fixture';

const origin = 'https://account-database.oneaster.test';
const owner = { issuer: 'https://api.oneaster.test', id: 'one' };
const key = ['playground:text', 'model-one', 'active'];
let script = '';

test.beforeAll(() => {
  script = execFileSync(
    'bun',
    ['build', resolvePath('e2e/support/account-database-probe.ts'), '--target=browser'],
    { encoding: 'utf8' },
  );
});

async function pages(context: BrowserContext) {
  await context.route(`${origin}/**`, (route) => {
    const module = new URL(route.request().url()).pathname === '/database.js';
    return route.fulfill({
      contentType: module ? 'application/javascript' : 'text/html',
      body: module ? script : '<script type="module" src="/database.js"></script>',
    });
  });
  const first = await context.newPage();
  const second = await context.newPage();
  await Promise.all([first.goto(origin), second.goto(origin)]);
  return { first, second };
}

async function write(page: Page, revision: number, value: string) {
  return page.evaluate(
    ({ owner: account, key: recordKey, revision: expectedRevision, value: content }) =>
      window.accountDatabaseProbe.writeAccountDatabase(
        account,
        {
          compareKey: recordKey,
          expectedRecordRevision: 0,
          updates: [{ key: recordKey, value: content }],
          removeKeys: [],
        },
        expectedRevision,
      ),
    { owner, key, revision, value },
  );
}

test('logout in another tab prevents a queued first save from restoring cleared history', async ({
  context,
}) => {
  const { first, second } = await pages(context);
  await first.evaluate(
    ({ owner: account, key: recordKey }) =>
      window.accountDatabaseProbe.readAccountDatabase(account, recordKey),
    { owner, key },
  );
  const retired = await first.evaluate(() => window.accountDatabaseProbe.accountDatabaseRevision());
  await second.evaluate(() => window.accountDatabaseProbe.clearAccountDatabase());
  expect(await write(first, retired, 'private content before logout')).toBe(false);
  expect(
    await second.evaluate(
      ({ owner: account, key: recordKey }) =>
        window.accountDatabaseProbe.readAccountDatabase(account, recordKey),
      { owner, key },
    ),
  ).toBeUndefined();
  await second.evaluate(
    (account) => window.accountDatabaseProbe.clearAccountDatabase(account),
    owner,
  );
  expect(await write(first, retired, 'retired content after login again')).toBe(false);
  const current = await second.evaluate(() =>
    window.accountDatabaseProbe.accountDatabaseRevision(),
  );
  expect(await write(second, current, 'new authenticated draft')).toBe(true);
  expect(
    await second.evaluate(
      ({ owner: account, key: recordKey }) =>
        window.accountDatabaseProbe.readAccountDatabase(account, recordKey),
      { owner, key },
    ),
  ).toEqual({ value: 'new authenticated draft', revision: 1 });
});

test('same-account tab initialization keeps valid writes while a different account invalidates them', async ({
  context,
}) => {
  const { first, second } = await pages(context);
  await first.evaluate(
    (account) => window.accountDatabaseProbe.clearAccountDatabase(account),
    owner,
  );
  await first.evaluate(
    ({ owner: account, key: recordKey }) =>
      window.accountDatabaseProbe.readAccountDatabase(account, recordKey),
    { owner, key },
  );
  const revision = await first.evaluate(() =>
    window.accountDatabaseProbe.accountDatabaseRevision(),
  );
  await second.evaluate(
    (account) => window.accountDatabaseProbe.clearAccountDatabase(account),
    owner,
  );
  expect(await write(first, revision, 'draft from another valid tab')).toBe(true);
  await second.evaluate(() =>
    window.accountDatabaseProbe.clearAccountDatabase({
      issuer: 'https://api.oneaster.test',
      id: 'two',
    }),
  );
  expect(await write(first, revision, 'retired account content')).toBe(false);
  expect(
    await second.evaluate(
      ({ owner: account, key: recordKey }) =>
        window.accountDatabaseProbe.readAccountDatabase(account, recordKey),
      { owner, key },
    ),
  ).toBeUndefined();
});

test('a first write already waiting for the browser database cannot finish after another tab logs out', async ({
  context,
}) => {
  const { first, second } = await pages(context);
  await first.evaluate(
    (account) => window.accountDatabaseProbe.clearAccountDatabase(account),
    owner,
  );
  const revision = await first.evaluate(() =>
    window.accountDatabaseProbe.accountDatabaseRevision(),
  );
  const debugging = await context.newCDPSession(first);
  await debugging.send('Debugger.enable');
  const paused = Promise.withResolvers<void>();
  debugging.once('Debugger.paused', () => paused.resolve());
  const input = JSON.stringify({ owner, key, revision });
  const pending = first.evaluate(`{
    const { owner, key, revision } = ${input};
    window.pendingAccountWrite = window.accountDatabaseProbe.writeAccountDatabase(owner, {
      compareKey: key, expectedRecordRevision: 0, removeKeys: [],
      updates: [{ key, value: 'Private draft queued before logout' }]
    }, revision);
    debugger;
  }`);
  try {
    try {
      await paused.promise;
      await second.evaluate(() => window.accountDatabaseProbe.clearAccountDatabase());
    } finally {
      await debugging.send('Debugger.resume');
    }
    await pending;
    expect(await first.evaluate('window.pendingAccountWrite')).toBe(false);
    expect(
      await second.evaluate(
        ({ owner: account, key: recordKey }) =>
          window.accountDatabaseProbe.readAccountDatabase(account, recordKey),
        { owner, key },
      ),
    ).toBeUndefined();
  } finally {
    await debugging.detach();
  }
});

test('pending account initialization cannot authorize an old draft after another tab logs out', async ({
  context,
}) => {
  const { first, second } = await pages(context);
  const debugging = await context.newCDPSession(first);
  await debugging.send('Debugger.enable');
  const paused = Promise.withResolvers<void>();
  debugging.once('Debugger.paused', () => paused.resolve());
  const input = JSON.stringify({ owner, key });
  const pending = first.evaluate(`{
    const { owner, key } = ${input};
    window.pendingAccountClear = window.accountDatabaseProbe.clearAccountDatabase(owner);
    window.pendingAccountWrite = window.accountDatabaseProbe.writeAccountDatabase(owner, {
      compareKey: key, expectedRecordRevision: 0, removeKeys: [],
      updates: [{ key, value: 'Private draft from retired initialization' }]
    }, window.accountDatabaseProbe.accountDatabaseRevision());
    debugger;
  }`);
  try {
    try {
      await paused.promise;
      await second.evaluate(
        'void (window.logoutCleanup = window.accountDatabaseProbe.clearAccountDatabase())',
      );
      await second.evaluate(async () => {
        const database = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open('oneaster-account');
          request.addEventListener('success', () => resolve(request.result), { once: true });
          request.addEventListener('error', () => reject(request.error), { once: true });
        });
        try {
          if (!database.objectStoreNames.contains('private-state')) return;
          await new Promise<void>((resolve, reject) => {
            const tx = database.transaction('private-state', 'readonly');
            tx.objectStore('private-state').count();
            tx.addEventListener('complete', () => resolve(), { once: true });
            tx.addEventListener('error', () => reject(tx.error), { once: true });
          });
        } finally {
          database.close();
        }
      });
    } finally {
      await debugging.send('Debugger.resume');
    }
    await pending;
    await first.evaluate('Promise.all([window.pendingAccountClear, window.pendingAccountWrite])');
    await second.evaluate('window.logoutCleanup');
    expect(
      await second.evaluate(
        ({ owner: account, key: recordKey }) =>
          window.accountDatabaseProbe.readAccountDatabase(account, recordKey),
        { owner, key },
      ),
    ).toBeUndefined();
  } finally {
    await debugging.detach();
  }
});

test('upgrading the account database preserves an existing private-state record', async ({
  context,
}) => {
  const { first } = await pages(context);
  await first.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oneaster-account', 1);
      request.addEventListener(
        'upgradeneeded',
        () => request.result.createObjectStore('private-state', { keyPath: 'key' }),
        { once: true },
      );
      request.addEventListener('success', () => resolve(request.result), { once: true });
      request.addEventListener('error', () => reject(request.error), { once: true });
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = database.transaction('private-state', 'readwrite');
        tx.objectStore('private-state').put({
          key: ['https://api.oneaster.test', 'one', 'playground:text', 'model-one', 'active'],
          owner: '["https://api.oneaster.test","one"]',
          value: 'existing conversation',
          revision: 7,
        });
        tx.addEventListener('complete', () => resolve(), { once: true });
        tx.addEventListener('error', () => reject(tx.error), { once: true });
      });
    } finally {
      database.close();
    }
  });
  expect(
    await first.evaluate(
      ({ owner: account, key: recordKey }) =>
        window.accountDatabaseProbe.readAccountDatabase(account, recordKey),
      { owner, key },
    ),
  ).toEqual({ value: 'existing conversation', revision: 7 });
});
