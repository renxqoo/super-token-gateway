import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { assertPortAvailable } from '../../assert-port-available';
import {
  alive,
  browserEntry,
  createLifecycleFixture,
  disposeFixture,
  harnessEntry,
  ledger,
  prepareBrowserFixture,
  prepareStalledBuild,
  startFixture,
  writeDriver,
} from './lifecycle-fixture';

async function assertStopped(directory: string) {
  const build = await ledger(directory, 'build.json');
  const worker = await ledger(directory, 'worker.json');
  expect(alive(build.pid)).toBe(false);
  expect(alive(build.runner)).toBe(false);
  expect(alive(worker.pid)).toBe(false);
  if (typeof worker.port !== 'number') throw new Error('Missing worker port');
  expect(await assertPortAvailable(worker.port)).toBe(worker.port);
  return build;
}

test('B-CMS-PROCESS AbortSignal stops the build and stubborn worker subtree and releases its port', async () => {
  const directory = await createLifecycleFixture();
  await prepareStalledBuild(directory);
  const fixture = startFixture(directory, await writeDriver(directory));
  try {
    await ledger(directory, 'worker.json');
    fixture.child.kill('SIGTERM');
    expect(await fixture.exited, fixture.output()).toBe(0);
    await assertStopped(directory);
  } finally {
    await disposeFixture(fixture, directory);
  }
}, 15000);

test('B-CMS-PROCESS cancelling the real harness during its build closes TLS sources and the build subtree', async () => {
  const directory = await createLifecycleFixture();
  await prepareStalledBuild(directory);
  const fixture = startFixture(directory, harnessEntry());
  try {
    await ledger(directory, 'worker.json');
    fixture.child.kill('SIGTERM');
    expect(await fixture.exited, fixture.output()).toBe(0);
    const build = await assertStopped(directory);
    if (typeof build.origin !== 'string') throw new Error('Missing fixture content origin');
    const port = Number(new URL(build.origin).port);
    expect(await assertPortAvailable(port)).toBe(port);
  } finally {
    await disposeFixture(fixture, directory);
  }
}, 15000);

test('B-CMS-PROCESS cancelling the browser entry stops Playwright and does not start a restore build', async () => {
  const directory = await createLifecycleFixture();
  await prepareBrowserFixture(directory);
  await writeFile(join(directory, '.env'), 'ONEASTER_LIFECYCLE_HOLD=1\n');
  const fixture = startFixture(directory, browserEntry(), ['e2e/native-content.spec.ts']);
  try {
    const browser = await ledger(directory, 'browser.json');
    fixture.child.kill('SIGTERM');
    expect(await fixture.exited, fixture.output()).toBe(143);
    expect(alive(browser.pid)).toBe(false);
    if (typeof browser.port !== 'number') throw new Error('Missing fixture browser port');
    expect(await assertPortAvailable(browser.port)).toBe(browser.port);
    await expect(readFile(join(directory, 'restored.json'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });
  } finally {
    await disposeFixture(fixture, directory);
  }
}, 15000);

test.each([0, 7])(
  'a completed CMS browser run with exit %s does not rebuild the independent production output',
  async (status) => {
    const directory = await createLifecycleFixture();
    await prepareBrowserFixture(directory);
    await writeFile(
      join(directory, '.env'),
      `ONEASTER_LIFECYCLE_EXIT=${status}\nONEASTER_CONTENT_ORIGIN=https://original.oneaster.test\n`,
    );
    const fixture = startFixture(directory, browserEntry(), ['e2e/native-content.spec.ts']);
    try {
      expect(await fixture.exited, fixture.output()).toBe(status);
      await expect(readFile(join(directory, 'restored.json'), 'utf8')).rejects.toMatchObject({
        code: 'ENOENT',
      });
    } finally {
      await disposeFixture(fixture, directory);
    }
  },
  15000,
);

test('the default browser entry runs ordinary and verification journeys without rebuilding the production output', async () => {
  const directory = await createLifecycleFixture();
  await prepareBrowserFixture(directory);
  const fixture = startFixture(directory, browserEntry());
  try {
    expect(await fixture.exited, fixture.output()).toBe(0);
    const phases = (await readFile(join(directory, 'phases.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as unknown);
    expect(phases).toEqual([
      { content: '1', args: ['test'] },
      { content: '1', args: ['test', '--config=playwright.turnstile.config.ts'] },
    ]);
    await expect(readFile(join(directory, 'restored.json'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });
  } finally {
    await disposeFixture(fixture, directory);
  }
}, 15000);

test('a selected browser spec disables dependency expansion while keeping the HTTP content source', async () => {
  const directory = await createLifecycleFixture();
  await prepareBrowserFixture(directory);
  const fixture = startFixture(directory, browserEntry(), ['e2e/docs.spec.ts', '--grep', 'pilot:']);
  try {
    expect(await fixture.exited, fixture.output()).toBe(0);
    const phases = (await readFile(join(directory, 'phases.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as unknown);
    expect(phases).toEqual([
      { content: '1', args: ['test', 'e2e/docs.spec.ts', '--grep', 'pilot:', '--no-deps'] },
    ]);
  } finally {
    await disposeFixture(fixture, directory);
  }
}, 15000);

test('mixed focused specs finish ordinary journeys before starting their isolated publication faults', async () => {
  const directory = await createLifecycleFixture();
  await prepareBrowserFixture(directory);
  const fixture = startFixture(directory, browserEntry(), [
    'e2e/docs.spec.ts',
    'e2e/native-content.spec.ts',
  ]);
  try {
    expect(await fixture.exited, fixture.output()).toBe(0);
    const phases = (await readFile(join(directory, 'phases.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as unknown);
    expect(phases).toEqual([
      { content: '1', args: ['test', 'e2e/docs.spec.ts', '--no-deps'] },
      { content: '1', args: ['test', 'e2e/native-content.spec.ts', '--no-deps'] },
    ]);
  } finally {
    await disposeFixture(fixture, directory);
  }
}, 15000);
