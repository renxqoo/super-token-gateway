import { afterEach, expect, test, vi } from 'vitest';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runReleaseWorkspace, withVerificationDocker } from '../release-workspace';

const directories: string[] = [];
const digest = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

afterEach(async () => {
  vi.restoreAllMocks();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

test('a failed container smoke preserves browser traces before its container is removed', async () => {
  const directory = await outputDirectory();
  const failureDirectory = join(directory, 'traces');
  let exists = true;
  const runDocker = async (args: string[]) => {
    if (args[0] === 'cp') {
      if (!exists) throw new Error('container already removed');
      await writeFile(join(failureDirectory, 'trace.zip'), 'browser failure trace');
    }
    if (args[0] === 'rm') exists = false;
    return '';
  };
  await expect(
    withVerificationDocker(
      runDocker,
      { container: 'verification', image: 'toolchain', failureDirectory },
      () => Promise.reject(new Error('smoke failed')),
    ),
  ).rejects.toThrow('smoke failed');
  expect(await readFile(join(failureDirectory, 'trace.zip'), 'utf8')).toBe('browser failure trace');
  expect(exists).toBe(false);
});

test('failed trace collection still reports the original verification failure and cleans up the container', async () => {
  const directory = await outputDirectory();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  let exists = true;
  const runDocker = (args: string[]) => {
    if (args[0] === 'rm') exists = false;
    return args[0] === 'cp' ? Promise.reject(new Error('copy failed')) : Promise.resolve('');
  };
  await expect(
    withVerificationDocker(
      runDocker,
      {
        container: 'verification',
        image: 'toolchain',
        failureDirectory: join(directory, 'traces'),
      },
      () => Promise.reject(new Error('original smoke failure')),
    ),
  ).rejects.toThrow('original smoke failure');
  expect(exists).toBe(false);
});

async function outputDirectory() {
  const directory = await mkdtemp(join(tmpdir(), 'oneaster-docker-output-'));
  directories.push(directory);
  return directory;
}

async function writeDockerArtifact(stage: string) {
  const name = 'oneaster-client-candidate.docker.tar.gz';
  await writeFile(join(stage, name), 'abc');
  await writeFile(join(stage, `${name}.sha256`), `${digest}  ${name}\n`);
}

test('a Docker release succeeds with one image package and checksum without requiring a standalone backup', async () => {
  const output = await outputDirectory();
  await runReleaseWorkspace({
    outputDirectory: output,
    id: 'candidate',
    build: writeDockerArtifact,
  });
  expect((await readdir(output)).toSorted()).toEqual([
    'oneaster-client-candidate.docker.tar.gz',
    'oneaster-client-candidate.docker.tar.gz.sha256',
  ]);
  expect(await readFile(join(output, 'oneaster-client-candidate.docker.tar.gz'), 'utf8')).toBe(
    'abc',
  );
});

test('a corrupt Docker artifact never appears in the output directory', async () => {
  const output = await outputDirectory();
  await expect(
    runReleaseWorkspace({
      outputDirectory: output,
      id: 'candidate',
      build: async (stage) => {
        await writeDockerArtifact(stage);
        await writeFile(join(stage, 'oneaster-client-candidate.docker.tar.gz'), 'corrupted');
      },
    }),
  ).rejects.toThrow('checksum');
  expect(await readdir(output)).toEqual([]);
});

test('cancelling after building the image package removes staged release files', async () => {
  const output = await outputDirectory();
  const controller = new AbortController();
  await expect(
    runReleaseWorkspace({
      outputDirectory: output,
      id: 'candidate',
      signal: controller.signal,
      build: async (stage) => {
        await writeDockerArtifact(stage);
        controller.abort(new Error('cancelled release'));
      },
    }),
  ).rejects.toThrow('cancelled release');
  expect(await readdir(output)).toEqual([]);
});

test('an existing Docker release remains unchanged when its ID is reused', async () => {
  const output = await outputDirectory();
  await writeDockerArtifact(output);
  await expect(
    runReleaseWorkspace({ outputDirectory: output, id: 'candidate', build: writeDockerArtifact }),
  ).rejects.toThrow('overwrite');
  expect(await readFile(join(output, 'oneaster-client-candidate.docker.tar.gz'), 'utf8')).toBe(
    'abc',
  );
});
