import { afterEach, describe, expect, it } from 'vitest';
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { withDeployLock as dockerLock } from '../docker-files';

const directories: string[] = [];
const noop = () => Promise.resolve();
async function lockPath() {
  const directory = await mkdtemp(join(tmpdir(), 'oneaster-kernel-lock-'));
  directories.push(directory);
  return join(directory, 'deploy.lock');
}

afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

describe('deployment process lock', () => {
  it.each(['SIGTERM', 'SIGKILL'] as const)(
    'terminated %s owner never blocks the next Docker deployment',
    async (signal) => {
      const lock = await lockPath();
      const module = fileURLToPath(new URL('../docker-files.ts', import.meta.url));
      const source = `import {withDeployLock} from ${JSON.stringify(module)}; await withDeployLock({lock:${JSON.stringify(lock)}},async()=>{process.stdout.write('locked');await Bun.sleep(1000000)});`;
      const child = Bun.spawn([process.execPath, '-e', source], { stdout: 'pipe', stderr: 'pipe' });
      const deadline = new AbortController();
      try {
        const reader = child.stdout.getReader();
        const readiness = await Promise.race([
          reader.read(),
          delay(5000, undefined, { signal: deadline.signal }).then(() => {
            throw new Error('Lock owner did not become ready');
          }),
        ]);
        deadline.abort();
        expect(new TextDecoder().decode(readiness.value)).toContain('locked');
        await expect(dockerLock({ lock }, () => Promise.resolve('stolen'))).rejects.toThrow(
          'Another deployment',
        );
        child.kill(signal);
        await child.exited;
        await expect(dockerLock({ lock }, () => Promise.resolve('released'))).resolves.toBe(
          'released',
        );
        await expect(dockerLock({ lock }, () => Promise.resolve('Docker acquired'))).resolves.toBe(
          'Docker acquired',
        );
      } finally {
        deadline.abort();
        child.kill();
        await child.exited;
      }
    },
  );

  it('concurrent Docker operations contend on the same live lock and release it after errors', async () => {
    const lock = await lockPath();
    await expect(
      dockerLock({ lock }, async () => {
        await expect(dockerLock({ lock }, noop)).rejects.toThrow('Another deployment');
        throw new Error('Release rejected');
      }),
    ).rejects.toThrow('Release rejected');
    await expect(dockerLock({ lock }, () => Promise.resolve('released'))).resolves.toBe('released');
  });

  it('unsafe symlinks and permissive files are rejected without modifying their contents', async () => {
    const lock = await lockPath();
    const target = `${lock}.target`;
    const kernel = `${lock}.flock`;
    await writeFile(target, 'protected', { mode: 0o600 });
    await symlink(target, kernel);
    await expect(dockerLock({ lock }, noop)).rejects.toThrow();
    expect(await readFile(target, 'utf8')).toBe('protected');
    await rm(kernel);
    await writeFile(kernel, 'untrusted', { mode: 0o666 });
    await chmod(kernel, 0o666);
    await expect(dockerLock({ lock }, noop)).rejects.toThrow();
    expect(await readFile(kernel, 'utf8')).toBe('untrusted');
  });

  it('legacy directory locks are preserved and require explicit migration', async () => {
    const lock = await lockPath();
    await mkdir(lock, { mode: 0o700 });
    await writeFile(join(lock, 'pid'), `${process.pid}\n`);
    await expect(dockerLock({ lock }, noop)).rejects.toThrow('legacy');
    expect((await lstat(lock)).isDirectory()).toBe(true);
    expect(await readFile(join(lock, 'pid'), 'utf8')).toBe(`${process.pid}\n`);
  });
});
