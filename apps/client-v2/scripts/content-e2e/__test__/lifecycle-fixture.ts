import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, copyFile, readFile, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isRecord } from '../../../src/lib/validation';

const root = process.cwd();

export async function createLifecycleFixture() {
  const directory = await mkdtemp(join(tmpdir(), 'oneaster-process-lifecycle-'));
  await mkdir(join(directory, 'e2e/support/tls'), { recursive: true });
  for (const name of ['local-test-cert.pem', 'local-test-key.pem'])
    await copyFile(resolve('e2e/support/tls', name), join(directory, 'e2e/support/tls', name));
  await writeFile(
    join(directory, 'package.json'),
    JSON.stringify({ scripts: { build: 'bun build.ts' } }),
  );
  return directory;
}

export async function prepareStalledBuild(directory: string) {
  await writeFile(
    join(directory, 'build.ts'),
    `
    import {spawn} from 'node:child_process';
    process.on('SIGTERM',()=>{});
    const child=spawn(process.execPath,['worker.ts'],{stdio:'inherit'});
    await Bun.write('build.json',JSON.stringify({pid:process.pid,runner:process.ppid,worker:child.pid,origin:process.env.ONEASTER_CONTENT_ORIGIN}));
    setInterval(()=>{},30000);
  `,
  );
  await writeFile(
    join(directory, 'worker.ts'),
    `
    process.on('SIGTERM',()=>{});
    const server=Bun.serve({port:0,hostname:'127.0.0.1',fetch:()=>new Response('fixture')});
    await Bun.write('worker.json',JSON.stringify({pid:process.pid,port:server.port}));
  `,
  );
}

export async function prepareBrowserFixture(directory: string) {
  await mkdir(join(directory, 'node_modules/.bin'), { recursive: true });
  await writeFile(
    join(directory, 'build.ts'),
    `
    await Bun.write('restored.json',JSON.stringify({origin:process.env.ONEASTER_CONTENT_ORIGIN??null}));
  `,
  );
  const executable = join(directory, 'node_modules/.bin/playwright');
  await writeFile(
    executable,
    `#!/usr/bin/env bun
    import {appendFile} from 'node:fs/promises';
    await appendFile('phases.jsonl',JSON.stringify({content:process.env.ONEASTER_E2E_CONTENT,args:process.argv.slice(2)})+'\\n');
    if(process.env.ONEASTER_LIFECYCLE_HOLD!=='1')process.exit(Number(process.env.ONEASTER_LIFECYCLE_EXIT??'0'));
    const server=Bun.serve({port:0,hostname:'127.0.0.1',fetch:()=>new Response('fixture')});
    process.on('SIGTERM',()=>{server.stop(true);process.exit(0);});
    await Bun.write('browser.json',JSON.stringify({pid:process.pid,port:server.port}));
  `,
  );
  await chmod(executable, 0o755);
}

export function startFixture(directory: string, entry: string, arguments_: string[] = []) {
  const { ONEASTER_CONTENT_ORIGIN: ambientContentOrigin, ...environment } = process.env;
  void ambientContentOrigin;
  const child = spawn(process.execPath, [entry, ...arguments_], {
    cwd: directory,
    env: {
      ...environment,
      ONEASTER_E2E_CONTENT: '1',
      ONEASTER_E2E_MODE: 'production',
      ONEASTER_E2E_PORT: '0',
      ONEASTER_SITE_ORIGIN: 'https://oneaster.test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    output += String(chunk);
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    output += String(chunk);
  });
  const exited = new Promise<number | null>((done, reject) => {
    child.once('error', reject);
    child.once('exit', done);
  });
  return { child, exited, output: () => output };
}

export async function writeDriver(directory: string) {
  const entry = join(directory, 'driver.ts');
  await writeFile(
    entry,
    `
    import {buildContentTestClient} from ${JSON.stringify(join(root, 'scripts/content-e2e/build-content-test-client.ts'))};
    const abort=new AbortController();
    process.on('SIGTERM',()=>abort.abort(new Error('Fixture cancelled')));
    try{await buildContentTestClient(process.env,abort.signal);}catch(error){if(error!==abort.signal.reason)throw error;}
  `,
  );
  return entry;
}

export async function ledger(directory: string, name: string) {
  for (let attempts = 0; attempts < 160; attempts++) {
    try {
      return await readRecord(directory, name);
    } catch {}
    await delay(25);
  }
  throw new Error(`Fixture did not publish ${name}`);
}

export function alive(pid: unknown) {
  if (typeof pid !== 'number') throw new Error('Fixture PID is missing');
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function disposeFixture(fixture: ReturnType<typeof startFixture>, directory: string) {
  fixture.child.kill('SIGTERM');
  const deadline = new AbortController();
  try {
    await Promise.race([fixture.exited, delay(3000, undefined, { signal: deadline.signal })]);
  } finally {
    deadline.abort();
  }
  for (const name of ['build.json', 'worker.json', 'browser.json']) {
    let value: Record<string, unknown>;
    try {
      value = await readRecord(directory, name);
    } catch {
      continue;
    }
    for (const field of ['pid', 'runner', 'worker']) {
      const pid = value[field];
      if (typeof pid === 'number') {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {}
      }
    }
  }
  fixture.child.kill('SIGKILL');
}

export function harnessEntry() {
  return join(root, 'scripts/start-auth-e2e-server.ts');
}
export function browserEntry() {
  return join(root, 'scripts/e2e.ts');
}

async function readRecord(directory: string, name: string) {
  const value: unknown = JSON.parse(await readFile(join(directory, name), 'utf8'));
  if (!isRecord(value)) throw new Error('Invalid fixture ledger');
  return value;
}
