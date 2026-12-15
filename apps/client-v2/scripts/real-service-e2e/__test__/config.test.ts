import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  readRealAccount,
  realServiceConfig,
  realServiceLocales,
  redactRealServiceText,
} from '../config';

const directories: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function accountFile(contents: string) {
  const directory = mkdtempSync(join(tmpdir(), 'oneaster-real-account-'));
  directories.push(directory);
  const file = join(directory, 'account.json');
  writeFileSync(file, contents, { mode: 0o600 });
  vi.stubEnv('ONEASTER_REAL_ACCOUNT_FILE', file);
  return file;
}

it('rejects missing origins instead of selecting fixture or fallback services', () => {
  vi.stubEnv('ONEASTER_REAL_APP_ORIGIN', '');
  expect(() => realServiceConfig()).toThrow('ONEASTER_REAL_APP_ORIGIN is required');
});

it('rejects embedded credentials without including them in origin validation errors', () => {
  vi.stubEnv('ONEASTER_REAL_APP_ORIGIN', 'https://sensitive-user:sensitive-password@example.com');
  expect(() => realServiceConfig()).toThrow('without credentials');
  try {
    realServiceConfig();
  } catch (error) {
    expect(String(error)).not.toContain('sensitive-password');
  }
});

it('rejects duplicate project locales rather than silently omitting a requested language', () => {
  vi.stubEnv('ONEASTER_REAL_LOCALES', 'en,zh,en');
  expect(() => realServiceLocales()).toThrow('unique locale codes');
});

it('redacts real account values and URL query credentials from diagnostic reports', () => {
  accountFile(JSON.stringify({ username: 'private-test-user', password: 'private-test-password' }));
  const diagnostic = redactRealServiceText(
    'private-test-user private-test-password https://app.example/path?token=signed-value#private Bearer secret-value sk-full-private-key',
  );
  expect(diagnostic).not.toMatch(
    /private-test|signed-value|secret-value|full-private-key|#private/,
  );
  expect(diagnostic).toContain('https://app.example/path');
});

it('reports malformed account files without reproducing their sensitive content', () => {
  accountFile('{"password":"sensitive-unclosed');
  expect(() => readRealAccount()).toThrow('The real account file must be readable JSON');
  expect(redactRealServiceText('sensitive-unclosed')).toBe(
    '[diagnostic redacted: account file unavailable]',
  );
});
