import { expect, test } from 'vitest';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  browserEntry,
  createLifecycleFixture,
  disposeFixture,
  harnessEntry,
  startFixture,
} from './lifecycle-fixture';

test('isolated production browser plans build once and leave the production artifact untouched', async () => {
  const directory = await createLifecycleFixture();
  await mkdir(join(directory, 'node_modules/next/dist/bin'), { recursive: true });
  await mkdir(join(directory, 'node_modules/.bin'), { recursive: true });
  await mkdir(join(directory, '.next'), { recursive: true });
  await writeFile(join(directory, '.next/BUILD_ID'), 'existing-production-artifact');
  await writeFile(join(directory, '.env'), 'ONEASTER_LIFECYCLE_HARNESS=1\n');
  await writeFile(
    join(directory, 'build.ts'),
    `
    import { appendFile, mkdir, writeFile } from 'node:fs/promises';
    await mkdir('.next/e2e', { recursive: true });
    await writeFile('.next/e2e/content-origin', process.env.ONEASTER_CONTENT_ORIGIN ?? '');
    await appendFile('builds.jsonl', JSON.stringify({ origin: process.env.ONEASTER_CONTENT_ORIGIN }) + '\\n');
  `,
  );
  await writeFile(
    join(directory, 'node_modules/next/dist/bin/next'),
    `
    const origin = await Bun.file('.next/e2e/content-origin').text();
    if (origin !== process.env.ONEASTER_CONTENT_ORIGIN) throw new Error('Test build origin does not match its fixture');
    const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
    const server = Bun.serve({ hostname: '127.0.0.1', port, fetch: () => new Response('ready') });
    process.on('SIGTERM', () => { server.stop(true); process.exit(143); });
  `,
  );
  const browser = join(directory, 'node_modules/.bin/playwright');
  await writeFile(
    browser,
    `#!/usr/bin/env bun
    import { spawn } from 'node:child_process';
    import { appendFile } from 'node:fs/promises';
    const child = spawn(process.execPath, [${JSON.stringify(harnessEntry())}], { stdio: ['ignore', 'pipe', 'inherit'] });
    let output = '';
    let ready = false;
    child.stdout.on('data', chunk => {
      output += String(chunk);
      if (!ready && output.includes('Local authentication browser harness ready')) {
        ready = true;
        child.kill('SIGTERM');
      }
    });
    process.on('SIGTERM', () => child.kill('SIGTERM'));
    const status = await new Promise((done, reject) => { child.once('exit', done); child.once('error', reject); });
    if (!ready || status !== 0) throw new Error('Browser harness failed: ' + output);
    await appendFile('plans.jsonl', JSON.stringify(process.argv.slice(2)) + '\\n');
  `,
  );
  await chmod(browser, 0o755);
  const fixture = startFixture(directory, browserEntry(), [
    'e2e/docs.spec.ts',
    'e2e/native-content.spec.ts',
  ]);
  try {
    expect(await fixture.exited, fixture.output()).toBe(0);
    const builds = (await readFile(join(directory, 'builds.jsonl'), 'utf8')).trim().split('\n');
    expect(builds).toHaveLength(1);
    expect(
      (await readFile(join(directory, 'plans.jsonl'), 'utf8')).trim().split('\n'),
    ).toHaveLength(2);
    expect(await readFile(join(directory, '.next/BUILD_ID'), 'utf8')).toBe(
      'existing-production-artifact',
    );
  } finally {
    await disposeFixture(fixture, directory);
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);
