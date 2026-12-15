import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';

function lintComponent(source: string) {
  const directory = mkdtempSync(join(tmpdir(), 'oneaster-ternary-lint-'));
  try {
    const file = join(directory, 'status-label.tsx');
    writeFileSync(file, source);
    return spawnSync(
      resolve('node_modules/.bin/oxlint'),
      ['--config', resolve('.oxlintrc.json'), '--deny-warnings', '--format', 'unix', file],
      { encoding: 'utf8' },
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('lint rejects chained ternaries used to select a fallback in TSX', () => {
  const result = lintComponent(`export function StatusLabel({ state }: { state: string }) {
    const label = state === 'new' ? 'New' : state === 'closed' ? 'Closed' : 'Open';
    return <span>{label}</span>;
  }`);
  expect(result.status).toBe(1);
  expect(result.stdout).toContain('eslint(no-nested-ternary)');
});

test('lint accepts a single ternary in TSX', () => {
  const result = lintComponent(`export function StatusLabel({ closed }: { closed: boolean }) {
    return <span>{closed ? 'Closed' : 'Open'}</span>;
  }`);
  expect(result.status).toBe(0);
});
