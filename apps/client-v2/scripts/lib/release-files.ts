import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  access,
  chmod,
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { dockerReleaseDeployFiles } from './release-deployment';

interface CopyContext {
  root: string;
  ancestors: Set<string>;
  excludeTests?: boolean;
}

const privateNames = new Set(['.git', '.ssh', '.aws', '.npmrc', '.netrc', 'certs', 'secrets']);

export function validateReleaseId(id: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(id))
    throw new Error('Release ID must match [A-Za-z0-9][A-Za-z0-9_-]{0,79}');
  return id;
}

export function isPrivateReleasePath(path: string) {
  return path.split(/[\\/]/).some((name) => {
    const lower = name.toLowerCase();
    return (
      privateNames.has(lower) ||
      lower === '.ds_store' ||
      lower === '.env' ||
      lower.startsWith('.env.') ||
      lower.endsWith('.env') ||
      /\.env\.(?!example$)/.test(lower) ||
      /\.(?:pem|key|p12|pfx|jks|keystore|crt|cer)$/.test(lower)
    );
  });
}

function confinedPath(root: string, path: string) {
  const local = relative(root, path);
  if (local === '..' || local.startsWith(`..${sep}`) || resolve(root, local) !== path)
    throw new Error(`Release dependency escapes the project: ${path}`);
  return local;
}

async function copyReleaseTree(source: string, target: string, context: CopyContext) {
  const localSource = relative(context.root, source);
  if (isPrivateReleasePath(localSource)) return;
  if (
    context.excludeTests &&
    localSource
      .split(sep)
      .some(
        (name) =>
          ['__test__', '__tests__', 'test', 'tests'].includes(name) ||
          /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(name),
      )
  )
    return;
  const actual = await realpath(source);
  const local = confinedPath(context.root, actual);
  if (isPrivateReleasePath(local))
    throw new Error(`Release symlink resolves to a private path: ${source}`);
  if (context.ancestors.has(actual)) throw new Error(`Cyclic release dependency: ${source}`);
  const info = await lstat(actual);
  if (info.isFile()) {
    await copyFile(actual, target);
    await chmod(target, info.mode & 0o755);
    return;
  }
  if (!info.isDirectory()) throw new Error(`Unsupported release file type: ${source}`);
  await mkdir(target, { recursive: true, mode: 0o755 });
  const ancestors = new Set([...context.ancestors, actual]);
  for (const name of await readdir(actual))
    await copyReleaseTree(join(actual, name), join(target, name), { ...context, ancestors });
}

export async function copyReleaseDirectory(
  source: string,
  target: string,
  options: { root: string; excludeTests?: boolean },
) {
  const root = await realpath(options.root);
  confinedPath(root, await realpath(source));
  await copyReleaseTree(source, target, {
    root,
    ancestors: new Set(),
    excludeTests: options.excludeTests,
  });
}

async function assertBuild(root: string) {
  try {
    await access(join(root, '.next/standalone/server.js'));
    const build = await readFile(join(root, '.next/BUILD_ID'), 'utf8');
    const standalone = await readFile(join(root, '.next/standalone/.next/BUILD_ID'), 'utf8');
    const staticInfo = await lstat(join(root, '.next/static'));
    if (!build.trim() || build !== standalone || !staticInfo.isDirectory())
      throw new Error('The standalone build does not match the completed build');
  } catch {
    throw new Error('Run bun run build before packaging a complete production standalone output');
  }
}

export async function stageDockerBuild(source: string, stage: string, nodeVersion: string) {
  const root = await realpath(source);
  await assertBuild(root);
  await mkdir(stage, { recursive: true });
  const runtime = join(stage, 'runtime');
  const context = { root, ancestors: new Set<string>() };
  await copyReleaseTree(join(root, '.next/standalone'), runtime, context);
  for (const stale of ['public', '.next/static', '.next/cache'])
    await rm(join(runtime, stale), { recursive: true, force: true });
  await copyReleaseTree(join(root, '.next/static'), join(runtime, '.next/static'), context);
  const publicPath = join(root, 'public');
  if (await lstat(publicPath).catch(() => null))
    await copyReleaseTree(publicPath, join(runtime, 'public'), context);
  for (const file of dockerReleaseDeployFiles) {
    const target = join(stage, file);
    await mkdir(dirname(target), { recursive: true });
    await copyReleaseTree(join(root, file), target, context);
  }
  await copyReleaseDirectory(join(root, 'Dockerfile'), join(stage, 'Dockerfile'), { root });
  await writeFile(
    join(stage, 'build.json'),
    JSON.stringify({
      platform: process.platform,
      arch: process.arch,
      nodeVersion,
      buildId: (await readFile(join(root, '.next/BUILD_ID'), 'utf8')).trim(),
    }),
  );
}

export async function sha256File(path: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
