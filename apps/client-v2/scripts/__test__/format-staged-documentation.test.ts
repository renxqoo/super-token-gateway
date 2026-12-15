import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import definition from '../../package.json';

const directories: string[] = [];

function fixture() {
  const [command] = definition['lint-staged']['*.{json,md,css}'];
  const [binary, ...arguments_] = command.split(/\s+/);
  const executable = resolve('node_modules/.bin', binary);
  const directory = mkdtempSync(join(tmpdir(), 'oneaster-staged-format-'));
  directories.push(directory);
  mkdirSync(join(directory, 'docs'));
  writeFileSync(join(directory, '.oxfmtrc.json'), readFileSync(resolve('.oxfmtrc.json')));
  writeFileSync(join(directory, 'docs/guide.md'), '# Local documentation\n');
  return {
    directory,
    run: (...files: string[]) =>
      spawnSync(executable, [...arguments_, ...files], { cwd: directory, encoding: 'utf8' }),
  };
}

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

test('documentation-only commits succeed when every staged file is intentionally ignored', () => {
  const current = fixture();
  expect(current.run('docs/guide.md').status).toBe(0);
});

test('ignored documentation does not prevent eligible staged JSON from being formatted', () => {
  const current = fixture();
  const source = '{\n"a":1,  "b":2 }\n';
  const file = join(current.directory, 'settings.json');
  writeFileSync(file, source);
  expect(current.run('docs/guide.md', 'settings.json').status).toBe(0);
  const formatted = readFileSync(file, 'utf8');
  expect(formatted).not.toBe(source);
  expect(JSON.parse(formatted)).toEqual({ a: 1, b: 2 });
});

test('eligible staged parse errors still fail instead of being hidden by ignore handling', () => {
  const current = fixture();
  writeFileSync(join(current.directory, 'settings.json'), '{"unfinished":');
  const result = current.run('settings.json');
  expect(result.error).toBeUndefined();
  expect(result.status).toBeGreaterThan(0);
});
