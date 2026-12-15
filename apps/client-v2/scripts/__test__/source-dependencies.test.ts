import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, expect, test } from 'vitest';
import { collectRuntimeImports } from './collect-runtime-imports';
import { readSourceDependencies } from '../read-source-dependencies';
import { findRuntimeCycles } from '../find-runtime-cycles';

const directories: string[] = [];

function createSource(files: Record<string, string>) {
  const directory = mkdtempSync(join(tmpdir(), 'oneaster-dependencies-'));
  directories.push(directory);
  for (const [file, source] of Object.entries(files)) {
    const target = join(directory, file);
    mkdirSync(resolve(target, '..'), { recursive: true });
    writeFileSync(target, source);
  }
  return directory;
}

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

test('ARCH-002 client dependency closure includes literal dynamic imports and ignores type-only references', () => {
  const directory = createSource({
    'entry.ts':
      'import type { Private } from "./type"; export const load = () => import("./lazy");',
    'type.ts': 'export type Private = string;',
    'lazy.ts': 'import "server-only"; export const value = 1;',
  });
  const dependencies = [...collectRuntimeImports(join(directory, 'entry.ts'))];
  expect(dependencies).toContain(join(directory, 'lazy.ts'));
  expect(dependencies).toContain('server-only');
  expect(dependencies).not.toContain(join(directory, 'type.ts'));
});

test.each([
  [
    'ARCH-003 literal dynamic import cannot bypass module entry',
    {
      'src/modules/home/view.ts':
        'export const load = () => import("../auth/service/private.server");',
      'src/modules/auth/service/private.server.ts': 'import "server-only"; export const value = 1;',
    },
    'Import bypasses public module entry',
  ],
  [
    'ARCH-004 all module server runtimes declare server-only',
    {
      'src/modules/models/server.ts': 'export const value = 1;',
    },
    'Server runtime must declare server-only',
  ],
  [
    'ARCH-005 runtime cycles fail the architecture gate',
    {
      'src/modules/home/index.ts': 'export { value } from "./value";',
      'src/modules/home/value.ts':
        'import { value as previous } from "./index"; export const value = previous;',
    },
    'Runtime import cycle',
  ],
])('%s', (_name, files, failure) => {
  const directory = createSource(files);
  const result = spawnSync('bun', [resolve('scripts/check-architecture.ts')], {
    cwd: directory,
    encoding: 'utf8',
  });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain(failure);
});

test('literal imports include templates and escaped strings without treating type references as runtime', () => {
  const { dependencies } = readSourceDependencies(
    'entry.ts',
    [
      'import type { Kind } from "./kind";',
      'export type { Shape } from "./shape";',
      'export { value } from "./value";',
      'const first = import(`./lazy`);',
      'const second = import("./escaped\\u002dname");',
      'type Private = import("./private").Private;',
      `const unknown = import(\`./\${name}\`);`,
    ].join('\n'),
  );
  expect(dependencies.filter(({ runtime }) => runtime).map(({ specifier }) => specifier)).toEqual([
    './value',
    './lazy',
    './escaped-name',
  ]);
  expect(dependencies.filter(({ runtime }) => !runtime).map(({ specifier }) => specifier)).toEqual([
    './kind',
    './shape',
    './private',
  ]);
});

test('cycle detection reports a self-loop and shared graph cycles without flagging a diamond', () => {
  const cycles = findRuntimeCycles(
    new Map([
      ['a', ['b', 'c']],
      ['b', ['d']],
      ['c', ['d']],
      ['d', []],
      ['self', ['self']],
      ['x', ['y']],
      ['y', ['x']],
    ]),
  );
  expect(cycles).toEqual([
    ['self', 'self'],
    ['x', 'y', 'x'],
  ]);
});

test('server action references are client-safe while direct dynamic server imports fail', () => {
  const directory = createSource({
    'src/app/page.tsx':
      '\'use client\'; import { action } from "./actions"; export const invoke = action;',
    'src/app/actions.ts':
      '\'use server\'; import { value } from "../modules/models/server"; export async function action() { return value; }',
    'src/modules/models/server.ts': 'import "server-only"; export const value = 1;',
  });
  const script = resolve('scripts/check-architecture.ts');
  expect(spawnSync('bun', [script], { cwd: directory, encoding: 'utf8' }).status).toBe(0);
  writeFileSync(
    join(directory, 'src/app/page.tsx'),
    '\'use client\'; export const load = () => import("../modules/models/server");',
  );
  const invalid = spawnSync('bun', [script], { cwd: directory, encoding: 'utf8' });
  expect(invalid.status).not.toBe(0);
  expect(invalid.stderr).toContain('Client entry reaches server runtime');
});
