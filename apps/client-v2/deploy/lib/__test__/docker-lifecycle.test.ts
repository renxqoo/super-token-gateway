import { afterEach, describe, expect, it } from 'vitest';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { DockerContext, DockerManifest } from '../docker-types';
import { checkDocker, initDocker, installDocker, rollbackDocker } from '../docker-lifecycle';
import { dockerManifest, verifyDockerPackage } from '../docker-package';
import { statusDocker, watchDocker } from '../docker-watch';
import { withDeployLock } from '../docker-files';

const fixtures: DockerFixture[] = [];
async function newFixture() {
  const result = await dockerFixture();
  fixtures.push(result);
  return result;
}

afterEach(async () => {
  for (const current of fixtures.splice(0))
    await rm(current.source, { recursive: true, force: true });
});

describe('Docker deployment lifecycle', () => {
  it('Docker 28 config IDs can install, recover and roll back images exported by Docker 29', async () => {
    const current = await newFixture();
    current.identity = 'config';
    await installDocker(current.context, await packageFixture(current.source, 'first'));
    await installDocker(current.context, await packageFixture(current.source, 'second'));
    current.health = 'unhealthy';
    await watchDocker(current.context);
    expect(current.restarts).toBe(1);
    await rollbackDocker(current.context);
    expect(current.tag).toBe('oneaster-client:first');
    expect(await readlink(join(current.context.paths.root, 'previous'))).toMatch(/second$/);
    await checkDocker(current.context);
  });

  it('rejects an unfamiliar engine image ID before starting an unverified container', async () => {
    const current = await newFixture();
    current.identity = 'unknown';
    await expect(
      installDocker(current.context, await packageFixture(current.source, 'first')),
    ).rejects.toThrow('identity');
    expect(current.exists).toBe(false);
    expect(await lstat(join(current.context.paths.root, 'current')).catch(() => null)).toBeNull();
  });

  it('creates a private production template without overwriting an existing environment', async () => {
    const current = await newFixture();
    const source = await packageFixture(current.source, 'first');
    await initDocker(current.context, source);
    expect((await lstat(current.context.paths.env)).mode & 0o777).toBe(0o600);
    await writeFile(current.context.paths.env, 'existing secret');
    await initDocker(current.context, source);
    expect(await readFile(current.context.paths.env, 'utf8')).toBe('existing secret');
  });

  it('loads an offline image and records a healthy managed release without build or pull', async () => {
    const current = await newFixture();
    const source = await packageFixture(current.source, 'first');
    await installDocker(current.context, source);
    expect(await readlink(join(current.context.paths.root, 'current'))).toBe(
      join(current.context.paths.root, 'releases/first'),
    );
    expect(await readFile(join(current.context.paths.root, 'current/image.env'), 'utf8')).toBe(
      'ADMIN_IMAGE=oneaster-client:first\n',
    );
    expect(await statusDocker(current.context)).toContain('running; health=healthy; release=first');
    expect(
      current.commands.some(
        (command) =>
          command.includes('build') || command.includes('pull') || command.includes('push'),
      ),
    ).toBe(false);
    await checkDocker(current.context);
  });

  it('checksum mismatch never loads an image or switches the running release', async () => {
    const current = await newFixture();
    await installDocker(current.context, await packageFixture(current.source, 'first'));
    const invalid = await packageFixture(current.source, 'second');
    await writeFile(join(invalid, 'image.tar'), 'corrupted');
    await expect(installDocker(current.context, invalid)).rejects.toThrow('checksum');
    expect(current.tag).toBe('oneaster-client:first');
    expect(await readlink(join(current.context.paths.root, 'current'))).toMatch(/first$/);
    expect(
      await lstat(join(current.context.paths.root, 'releases/second')).catch(() => null),
    ).toBeNull();
  });

  it('failed HTTPS readiness restores the prior persistent release and leaves it healthy', async () => {
    const current = await newFixture();
    await installDocker(current.context, await packageFixture(current.source, 'first'));
    current.blocked = 'oneaster-client:second';
    await expect(
      installDocker(current.context, await packageFixture(current.source, 'second')),
    ).rejects.toThrow('restored');
    expect(current.tag).toBe('oneaster-client:first');
    expect(await readlink(join(current.context.paths.root, 'current'))).toMatch(/first$/);
    await checkDocker(current.context);
    await expect(
      withDeployLock(current.context.paths, () => Promise.resolve('released')),
    ).resolves.toBe('released');
  });

  it('first deployment failure removes its container and never enables the recovery timer', async () => {
    const current = await newFixture();
    current.blocked = 'oneaster-client:first';
    await expect(
      installDocker(current.context, await packageFixture(current.source, 'first')),
    ).rejects.toThrow('restored');
    expect(current.exists).toBe(false);
    expect(await lstat(join(current.context.paths.root, 'current')).catch(() => null)).toBeNull();
    expect(await lstat(current.context.paths.timer).catch(() => null)).toBeNull();
  });

  it('rolls back to the previous verified image and makes the displaced release available', async () => {
    const current = await newFixture();
    await installDocker(current.context, await packageFixture(current.source, 'first'));
    await installDocker(current.context, await packageFixture(current.source, 'second'));
    await rollbackDocker(current.context);
    expect(current.tag).toBe('oneaster-client:first');
    expect(await readlink(join(current.context.paths.root, 'previous'))).toMatch(/second$/);
  });

  it('Node runtime upgrades keep the prior release available for rollback and recovery checks', async () => {
    const current = await newFixture();
    const { run } = current.context;
    current.context.run = (command) =>
      command[0] === 'docker' && command[1] === 'exec'
        ? Promise.resolve(current.tag === 'oneaster-client:first' ? 'v24.22.1' : 'v26.13.0')
        : run(command);
    await installDocker(current.context, await packageFixture(current.source, 'first', '24.22.1'));
    await installDocker(current.context, await packageFixture(current.source, 'second'));
    expect(await statusDocker(current.context)).toContain('healthy; release=second');
    await checkDocker(current.context);
    await rollbackDocker(current.context);
    expect(await statusDocker(current.context)).toContain('healthy; release=first');
    expect(await readlink(join(current.context.paths.root, 'previous'))).toMatch(/second$/);
    await checkDocker(current.context);
  });

  it('Node runtime upgrades restore the prior runtime when candidate health checks fail', async () => {
    const current = await newFixture();
    const { run } = current.context;
    current.context.run = (command) =>
      command[0] === 'docker' && command[1] === 'exec'
        ? Promise.resolve(current.tag === 'oneaster-client:first' ? 'v24.22.1' : 'v26.13.0')
        : run(command);
    await installDocker(current.context, await packageFixture(current.source, 'first', '24.22.1'));
    current.blocked = 'oneaster-client:second';
    await expect(
      installDocker(current.context, await packageFixture(current.source, 'second')),
    ).rejects.toThrow('prior deployment state was restored');
    expect(await statusDocker(current.context)).toContain('healthy; release=first');
    expect(
      await readlink(join(current.context.paths.root, 'previous')).catch(() => null),
    ).toBeNull();
    await checkDocker(current.context);
  });

  it('failed timer enablement cleans up a first deployment and disables its timer', async () => {
    const current = await newFixture();
    const { run } = current.context;
    current.context.run = (command) =>
      command[0] === 'systemctl' && command[1] === 'enable'
        ? Promise.reject(new Error('Timer start rejected'))
        : run(command);
    await expect(
      installDocker(current.context, await packageFixture(current.source, 'first')),
    ).rejects.toThrow('restored');
    expect(current.exists).toBe(false);
    expect(await lstat(join(current.context.paths.root, 'current')).catch(() => null)).toBeNull();
    expect(current.units.get('oneaster-client-docker-watch.timer')).toEqual({
      enabled: false,
      active: false,
    });
    expect(await lstat(current.context.paths.unit).catch(() => null)).toBeNull();
    expect(await lstat(current.context.paths.timer).catch(() => null)).toBeNull();
  });

  it('systemd state query failure never replaces the running deployment', async () => {
    const current = await newFixture();
    await installDocker(current.context, await packageFixture(current.source, 'first'));
    const { run } = current.context;
    current.context.run = (command) =>
      command[0] === 'systemctl' && ['show', 'is-active', 'is-enabled'].includes(command[1])
        ? Promise.reject(new Error('Systemd bus unavailable'))
        : run(command);
    await expect(
      installDocker(current.context, await packageFixture(current.source, 'second')),
    ).rejects.toThrow('Systemd bus unavailable');
    expect(current.tag).toBe('oneaster-client:first');
    expect(await readlink(join(current.context.paths.root, 'current'))).toMatch(/first$/);
  });

  it.each([
    'LoadState=loaded\nActiveState=active',
    'LoadState=masked\nActiveState=inactive\nUnitFileState=masked',
    'LoadState=loaded\nActiveState=activating\nUnitFileState=enabled',
  ])('rejects an ambiguous systemd snapshot before replacing code: %s', async (state) => {
    const current = await newFixture();
    await installDocker(current.context, await packageFixture(current.source, 'first'));
    const { run } = current.context;
    current.context.run = (command) =>
      command[0] === 'systemctl' && command[1] === 'show' ? Promise.resolve(state) : run(command);
    await expect(
      installDocker(current.context, await packageFixture(current.source, 'second')),
    ).rejects.toThrow('state');
    expect(current.tag).toBe('oneaster-client:first');
  });

  it('accepts explicitly missing systemd units during a first deployment', async () => {
    const current = await newFixture();
    const { run } = current.context;
    current.context.run = async (command) => {
      if (command[0] === 'systemctl' && command[1] === 'show') {
        const path = command.at(-1)?.endsWith('.timer')
          ? current.context.paths.timer
          : current.context.paths.unit;
        if (!(await lstat(path).catch(() => null)))
          return 'LoadState=not-found\nActiveState=inactive\nUnitFileState=\n';
      }
      return run(command);
    };
    await installDocker(current.context, await packageFixture(current.source, 'first'));
    expect(current.tag).toBe('oneaster-client:first');
    expect(current.units.get('oneaster-client-docker-watch.timer')).toEqual({
      enabled: true,
      active: true,
    });
  });

  it('restores unit files even when recovery state queries fail and reports incomplete recovery', async () => {
    const current = await newFixture();
    await installDocker(current.context, await packageFixture(current.source, 'first'));
    const unit = await readFile(current.context.paths.unit, 'utf8');
    const timer = await readFile(current.context.paths.timer, 'utf8');
    const candidate = await packageFixture(current.source, 'second');
    await writeFile(join(candidate, 'deploy/docker-watch.timer'), 'candidate timer');
    const { run } = current.context;
    let failed = false;
    current.context.run = async (command) => {
      if (command[0] === 'systemctl' && command[1] === 'show' && failed)
        throw new Error('State query unavailable');
      const result = await run(command);
      if (command[0] === 'systemctl' && command[1] === 'enable') {
        failed = true;
        throw new Error('Activation failed');
      }
      return result;
    };
    await expect(installDocker(current.context, candidate)).rejects.toThrow('recovery failed');
    expect(current.tag).toBe('oneaster-client:first');
    expect(await readFile(current.context.paths.unit, 'utf8')).toBe(unit);
    expect(await readFile(current.context.paths.timer, 'utf8')).toBe(timer);
  });

  it.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ])(
    'failed timer activation restores prior files and timer state enabled=%s active=%s',
    async (enabled, active) => {
      const current = await newFixture();
      await installDocker(current.context, await packageFixture(current.source, 'first'));
      const unit = await readFile(current.context.paths.unit, 'utf8');
      const timer = await readFile(current.context.paths.timer, 'utf8');
      current.units.set('oneaster-client-docker-watch.timer', { enabled, active });
      const candidate = await packageFixture(current.source, 'second');
      await writeFile(
        join(candidate, 'deploy/docker-watch.timer'),
        timer.replace('OnUnitActiveSec=60', 'OnUnitActiveSec=1'),
      );
      await writeFile(
        join(candidate, 'deploy/docker-watch.service'),
        unit.replace('MemoryMax=128M', 'MemoryMax=64M'),
      );
      const { run } = current.context;
      let rejected = false;
      current.context.run = async (command) => {
        const result = await run(command);
        if (command[0] === 'systemctl' && command[1] === 'enable' && !rejected) {
          rejected = true;
          throw new Error('Timer activation partially failed');
        }
        return result;
      };
      await expect(installDocker(current.context, candidate)).rejects.toThrow(
        'prior deployment state was restored',
      );
      expect(current.tag).toBe('oneaster-client:first');
      expect(await readFile(current.context.paths.unit, 'utf8')).toBe(unit);
      expect(await readFile(current.context.paths.timer, 'utf8')).toBe(timer);
      expect(current.units.get('oneaster-client-docker-watch.timer')).toEqual({ enabled, active });
      expect(current.units.get('oneaster-client-docker-watch.service')).toEqual({
        enabled: false,
        active: false,
      });
    },
  );

  it('failed restoration is reported instead of claiming recovery succeeded', async () => {
    const current = await newFixture();
    await installDocker(current.context, await packageFixture(current.source, 'first'));
    const { run } = current.context;
    current.context.run = (command) =>
      command[0] === 'systemctl' && command[1] === 'daemon-reload'
        ? Promise.reject(new Error('Manager unavailable'))
        : run(command);
    await expect(
      installDocker(current.context, await packageFixture(current.source, 'second')),
    ).rejects.toThrow('recovery failed');
  });

  it('first reload failure removes candidate files even when systemd has never loaded their units', async () => {
    const current = await newFixture();
    const { run } = current.context;
    let failed = false;
    current.context.run = (command) => {
      if (command[0] === 'systemctl' && command[1] === 'daemon-reload' && !failed) {
        failed = true;
        return Promise.reject(new Error('Initial reload rejected'));
      }
      if (command[0] === 'systemctl' && ['stop', 'disable'].includes(command[1]))
        return Promise.reject(new Error('Unit not loaded'));
      return run(command);
    };
    await expect(
      installDocker(current.context, await packageFixture(current.source, 'first')),
    ).rejects.toThrow('prior deployment state was restored');
    expect(await lstat(current.context.paths.unit).catch(() => null)).toBeNull();
    expect(await lstat(current.context.paths.timer).catch(() => null)).toBeNull();
    expect(current.exists).toBe(false);
  });

  it('failed unit stop still removes first-release files and reports recovery failure', async () => {
    const current = await newFixture();
    const { run } = current.context;
    current.context.run = async (command) => {
      if (command[0] === 'systemctl' && command[1] === 'stop') throw new Error('Stop rejected');
      const result = await run(command);
      if (command[0] === 'systemctl' && command[1] === 'enable')
        throw new Error('Activation rejected');
      return result;
    };
    await expect(
      installDocker(current.context, await packageFixture(current.source, 'first')),
    ).rejects.toThrow('recovery failed');
    expect(await lstat(current.context.paths.unit).catch(() => null)).toBeNull();
    expect(await lstat(current.context.paths.timer).catch(() => null)).toBeNull();
    expect(current.exists).toBe(false);
  });

  it('refuses to replace a Docker project which has no managed current release', async () => {
    const current = await newFixture();
    current.exists = true;
    await expect(
      installDocker(current.context, await packageFixture(current.source, 'first')),
    ).rejects.toThrow('unmanaged');
    expect(current.exists).toBe(true);
  });

  it('a healthy verified image is not rejected because an auxiliary Node patch version differs', async () => {
    const current = await newFixture();
    current.node = 'v26.12.1';
    await installDocker(current.context, await packageFixture(current.source, 'first'));
    await checkDocker(current.context);
    expect(await statusDocker(current.context)).toContain('running; health=healthy; release=first');
  });
});

describe('Docker artifact validation', () => {
  it('rejects private environment files and symbolic links before deploying', async () => {
    const current = await newFixture();
    const source = await packageFixture(current.source, 'first');
    await writeFile(join(source, 'deploy/.env.production'), 'secret');
    await expect(verifyDockerPackage(source)).rejects.toThrow('private');
    await rm(join(source, 'deploy/.env.production'));
    await symlink('/etc/passwd', join(source, 'deploy/linked-file'));
    await expect(verifyDockerPackage(source)).rejects.toThrow('regular');
  });

  it('rejects a modified installed image selection before rollback can start it', async () => {
    const current = await newFixture();
    await installDocker(current.context, await packageFixture(current.source, 'first'));
    await writeFile(
      join(current.context.paths.root, 'current/image.env'),
      'ADMIN_IMAGE=unexpected:latest\n',
    );
    await expect(checkDocker(current.context)).rejects.toThrow('does not match');
    expect(current.tag).toBe('oneaster-client:first');
  });

  it('rejects unrecognized release fields and platform mismatches', async () => {
    const current = await newFixture();
    const source = await packageFixture(current.source, 'first');
    const manifest = await dockerManifest(source);
    await writeFile(join(source, 'release.json'), JSON.stringify({ ...manifest, injected: true }));
    await expect(verifyDockerPackage(source)).rejects.toThrow('metadata');
    await writeFile(join(source, 'release.json'), JSON.stringify({ ...manifest, arch: 'arm64' }));
    await expect(verifyDockerPackage(source)).rejects.toThrow('metadata');
  });

  it.each([
    { nodeMajor: 26, nodeVersion: '24.22.1' },
    { nodeMajor: 26, nodeVersion: '26.13.0;unexpected' },
    { nodeMajor: '26', nodeVersion: '26.13.0' },
  ])('rejects inconsistent or malformed runtime metadata: %j', async (runtime) => {
    const current = await newFixture();
    const source = await packageFixture(current.source, 'first');
    const manifest = JSON.parse(await readFile(join(source, 'release.json'), 'utf8'));
    await writeFile(join(source, 'release.json'), JSON.stringify({ ...manifest, ...runtime }));
    await expect(verifyDockerPackage(source)).rejects.toThrow('metadata');
    expect(current.exists).toBe(false);
  });
});

describe('Docker liveness recovery', () => {
  it('recovers unhealthy running containers and enforces a five minute cooldown', async () => {
    const current = await newFixture();
    await installDocker(current.context, await packageFixture(current.source, 'first'));
    current.health = 'unhealthy';
    await watchDocker(current.context);
    expect(current.restarts).toBe(1);
    expect((await lstat(current.context.paths.state)).mode & 0o777).toBe(0o600);
    current.health = 'unhealthy';
    await watchDocker(current.context);
    expect(current.restarts).toBe(1);
    current.now += 300_000;
    await watchDocker(current.context);
    expect(current.restarts).toBe(2);
  });

  it('does not restart a manually stopped container or one with a backend readiness failure', async () => {
    const current = await newFixture();
    await installDocker(current.context, await packageFixture(current.source, 'first'));
    current.running = false;
    current.health = 'unhealthy';
    await watchDocker(current.context);
    current.running = true;
    current.health = 'healthy';
    current.blocked = current.tag;
    await watchDocker(current.context);
    expect(current.restarts).toBe(0);
  });

  it('skips quietly while a deployment holds the shared lock', async () => {
    const current = await newFixture();
    await installDocker(current.context, await packageFixture(current.source, 'first'));
    current.health = 'unhealthy';
    await withDeployLock(current.context.paths, async () => {
      await watchDocker(current.context);
      expect(current.restarts).toBe(0);
    });
  });
});

export interface DockerFixture {
  context: DockerContext;
  identity: 'manifest' | 'config' | 'unknown';
  source: string;
  exists: boolean;
  running: boolean;
  health: string;
  tag: string;
  blocked: string;
  node: string;
  restarts: number;
  commands: string[][];
  images: Map<string, string>;
  now: number;
  units: Map<string, { enabled: boolean; active: boolean }>;
}

const imageId = `sha256:${'a'.repeat(64)}`;
const deploy = fileURLToPath(new URL('../..', import.meta.url));

export async function packageFixture(
  root: string,
  id: string,
  nodeVersion = '26.13.0',
): Promise<string> {
  const source = join(root, id);
  await mkdir(join(source, 'deploy'), { recursive: true });
  const image = `offline-image-${id}`;
  await writeFile(join(source, 'image.tar'), image);
  const manifest: DockerManifest = {
    kind: 'docker',
    id,
    commit: 'b'.repeat(40),
    builtAt: '2026-10-23T01:00:00.000Z',
    platform: 'linux',
    arch: 'x64',
    nodeMajor: Number(nodeVersion.split('.')[0]),
    nodeVersion,
    image: `oneaster-client:${id}`,
    imageId: id === 'first' ? imageId : `sha256:${'c'.repeat(64)}`,
    configId: `sha256:${(id === 'first' ? 'e' : 'f').repeat(64)}`,
    imageSha256: createHash('sha256').update(image).digest('hex'),
  };
  await writeFile(join(source, 'release.json'), JSON.stringify(manifest));
  for (const file of [
    'docker.ts',
    'compose.host.yaml',
    'docker-watch.service',
    'docker-watch.timer',
  ])
    await writeFile(join(source, 'deploy', file), await readFile(join(deploy, file)));
  await writeFile(join(source, 'deploy/production.env.example'), 'NODE_ENV=production\n');
  return source;
}

export async function dockerFixture(): Promise<DockerFixture> {
  const source = await mkdtemp(join(tmpdir(), 'client-docker-test-'));
  const paths = {
    root: join(source, 'managed'),
    config: join(source, 'config'),
    env: join(source, 'config/docker.env'),
    lock: join(source, 'deploy.lock'),
    state: join(source, 'state/watch.json'),
    unit: join(source, 'units/watch.service'),
    timer: join(source, 'units/watch.timer'),
  };
  for (const directory of [join(paths.root, 'releases'), paths.config, dirname(paths.unit)])
    await mkdir(directory, { recursive: true });
  const fixture: DockerFixture = {
    source,
    identity: 'manifest',
    exists: false,
    running: false,
    health: 'healthy',
    tag: '',
    blocked: '',
    node: 'v26.13.0',
    restarts: 0,
    commands: [],
    images: new Map(),
    units: new Map([
      ['oneaster-client-docker-watch.timer', { enabled: false, active: false }],
      ['oneaster-client-docker-watch.service', { enabled: false, active: false }],
    ]),
    now: 1_000_000,
    context: {
      paths,
      run: () => Promise.resolve(''),
      config: () =>
        Promise.resolve({
          origin: 'https://oneaster.ai',
          hostname: 'oneaster.ai',
          port: 9090,
        }),
      health: () => Promise.resolve(),
      delay: () => Promise.resolve(),
      now: () => 1_000_000,
      bun: '/usr/local/bin/bun',
    },
  };
  fixture.context.run = (command) => fakeCommand(fixture, command);
  fixture.context.health = () =>
    fixture.tag === fixture.blocked
      ? Promise.reject(new Error('Readiness unavailable'))
      : Promise.resolve();
  fixture.context.delay = (milliseconds) => {
    fixture.now += milliseconds;
    return Promise.resolve();
  };
  fixture.context.now = () => fixture.now;
  return fixture;
}

async function fakeCompose(fixture: DockerFixture, command: string[]): Promise<string> {
  const index = command.indexOf('-f');
  const composePath = command[index + 1];
  const directory = dirname(dirname(composePath));
  const operation = command[index + 2];
  if (operation === 'ps') return fixture.exists ? 'd'.repeat(64) : '';
  if (operation === 'up') {
    const [, tag] = (await readFile(join(directory, 'image.env'), 'utf8')).trim().split('=');
    fixture.tag = tag;
    fixture.exists = true;
    fixture.running = true;
    fixture.health = 'healthy';
  }
  if (operation === 'down') {
    fixture.exists = false;
    fixture.running = false;
  }
  if (operation === 'restart') {
    fixture.restarts++;
    fixture.health = 'healthy';
  }
  return '';
}

async function fakeCommand(fixture: DockerFixture, command: string[]): Promise<string> {
  fixture.commands.push(command);
  if (command[0] === 'systemctl') return fakeSystemd(fixture, command);
  if (command[0] !== 'docker') return '';
  if (command[1] === 'info') return 'linux/x86_64';
  if (command[1] === 'compose') return fakeCompose(fixture, command);
  if (command[1] === 'ps') return fixture.exists ? 'd'.repeat(64) : '';
  if (command[1] === 'load') {
    const manifest: DockerManifest = JSON.parse(
      await readFile(join(dirname(command[3]), 'release.json'), 'utf8'),
    );
    const configId = `sha256:${(manifest.id === 'first' ? 'e' : 'f').repeat(64)}`;
    let observedId = manifest.imageId;
    if (fixture.identity === 'unknown') observedId = `sha256:${'9'.repeat(64)}`;
    else if (fixture.identity === 'config') observedId = configId;
    fixture.images.set(manifest.image, observedId);
  }
  if (command[1] === 'image')
    return JSON.stringify([
      { Id: fixture.images.get(command[3]), Os: 'linux', Architecture: 'amd64' },
    ]);
  if (command[1] === 'inspect')
    return JSON.stringify([
      {
        Image: fixture.images.get(fixture.tag),
        State: { Running: fixture.running, Health: { Status: fixture.health } },
      },
    ]);
  if (command[1] === 'exec') return fixture.node;
  return '';
}

function fakeSystemd(fixture: DockerFixture, command: string[]): string {
  const name = command.at(-1) ?? '';
  const state = fixture.units.get(name);
  if (command[1] === 'show')
    return state
      ? `LoadState=loaded\nActiveState=${state.active ? 'active' : 'inactive'}\nUnitFileState=${state.enabled ? 'enabled' : 'disabled'}\n`
      : 'LoadState=not-found\nActiveState=inactive\nUnitFileState=\n';
  if (!state) return '';
  if (command[1] === 'is-active' && !state.active) throw new Error('Inactive unit');
  if (command[1] === 'is-enabled' && !state.enabled) throw new Error('Disabled unit');
  if (command[1] === 'enable') state.enabled = true;
  if (command[1] === 'disable') state.enabled = false;
  if (command[1] === 'start' || (command[1] === 'enable' && command.includes('--now')))
    state.active = true;
  if (command[1] === 'stop' || (command[1] === 'disable' && command.includes('--now')))
    state.active = false;
  return '';
}
