import { afterEach, expect, test } from 'vitest';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { packageDockerRelease } from '../docker-release';
import { stageDockerBuild } from '../release-files';

const directories: string[] = [];
const commit = 'a'.repeat(40);

afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'oneaster-docker-package-'));
  directories.push(root);
  const source = join(root, 'source');
  const build = join(root, 'verified');
  const output = join(root, 'output');
  await mkdir(join(source, '.next/standalone/.next'), { recursive: true });
  await mkdir(join(source, '.next/static'), { recursive: true });
  await mkdir(join(source, 'public'));
  await mkdir(output);
  await writeFile(join(source, '.next/BUILD_ID'), 'verified-build');
  await writeFile(join(source, '.next/standalone/.next/BUILD_ID'), 'verified-build');
  await writeFile(join(source, '.next/standalone/server.js'), 'application server');
  await writeFile(join(source, '.next/static/main.css'), 'application styles');
  await writeFile(join(source, 'public/favicon.ico'), 'public icon');
  await writeFile(join(source, '.next/standalone/.env.local'), 'private environment');
  await cp(resolve('deploy'), join(source, 'deploy'), {
    recursive: true,
    filter: (path) => !path.includes('__test__'),
  });
  await cp(resolve('Dockerfile'), join(source, 'Dockerfile'));
  await stageDockerBuild(source, build, '26.13.0');
  await writeFile(
    join(build, 'build.json'),
    JSON.stringify({
      platform: 'linux',
      arch: 'x64',
      nodeVersion: '26.13.0',
      buildId: 'verified-build',
    }),
  );
  const imageSource = join(root, 'saved-image');
  await mkdir(imageSource);
  const config = '{"os":"linux","architecture":"amd64"}';
  const configDigest = createHash('sha256').update(config).digest('hex');
  await writeFile(join(imageSource, `${configDigest}.json`), config);
  await writeFile(
    join(imageSource, 'manifest.json'),
    JSON.stringify([
      { Config: `${configDigest}.json`, RepoTags: ['oneaster-client:candidate'], Layers: [] },
    ]),
  );
  let built = false;
  const runDocker = async (args: string[]) => {
    if (args[0] === 'build') {
      const context = args.at(-1) ?? '';
      expect(await readFile(join(context, 'runtime/.next/static/main.css'), 'utf8')).toBe(
        'application styles',
      );
      expect(await readFile(join(context, 'runtime/public/favicon.ico'), 'utf8')).toBe(
        'public icon',
      );
      expect(await readdir(join(context, 'runtime'))).not.toContain('.env.local');
      built = true;
    }
    if (args[0] === 'image' && args[1] === 'inspect')
      return JSON.stringify({ Id: `sha256:${configDigest}`, Os: 'linux', Architecture: 'amd64' });
    if (args[0] === 'image' && args[1] === 'save')
      execFileSync('tar', [
        '-cf',
        args[3],
        '-C',
        imageSource,
        'manifest.json',
        `${configDigest}.json`,
      ]);
    return '';
  };
  return { root, source, build, output, runDocker, wasBuilt: () => built };
}

test('one Docker artifact contains the image and Docker/Caddy deployment tools from the verified build', async () => {
  const current = await fixture();
  const result = await packageDockerRelease({
    root: current.build,
    outputDirectory: current.output,
    id: 'candidate',
    commit,
    runDocker: current.runDocker,
    verifyImage: () => Promise.resolve(),
  });
  const entries = execFileSync('tar', ['-tzf', result.archive], { encoding: 'utf8' })
    .trim()
    .split('\n');
  expect(entries).toContain('image.tar');
  expect(entries).toContain('release.json');
  expect(entries).toContain('deploy/caddy-client.example');
  expect(entries.some((name) => /(?:host\.ts|nginx|pm2|runtime\/)/.test(name))).toBe(false);
  expect((await readdir(current.output)).toSorted()).toEqual([
    'oneaster-client-candidate.docker.tar.gz',
    'oneaster-client-candidate.docker.tar.gz.sha256',
  ]);
  expect(result.manifest.nodeVersion).toBe('26.13.0');
});

test('mixed build IDs are rejected before any Docker image is built', async () => {
  const current = await fixture();
  await writeFile(join(current.build, 'runtime/.next/BUILD_ID'), 'unrelated-build');
  await expect(
    packageDockerRelease({
      root: current.build,
      outputDirectory: current.output,
      id: 'candidate',
      commit,
      runDocker: current.runDocker,
      verifyImage: () => Promise.resolve(),
    }),
  ).rejects.toThrow('build ID');
  expect(current.wasBuilt()).toBe(false);
  expect(await readdir(current.output)).toEqual([]);
});

test('a failed final image health check never exports a deployable release', async () => {
  const current = await fixture();
  await expect(
    packageDockerRelease({
      root: current.build,
      outputDirectory: current.output,
      id: 'candidate',
      commit,
      runDocker: current.runDocker,
      verifyImage: () => Promise.reject(new Error('image is unhealthy')),
    }),
  ).rejects.toThrow('unhealthy');
  expect(await readdir(current.output)).toEqual([]);
});
