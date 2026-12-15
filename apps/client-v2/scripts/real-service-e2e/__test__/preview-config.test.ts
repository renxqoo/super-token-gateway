import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { readRealPreviewConfig, realServiceTestIgnore, redactRealServiceText } from '../config';

const directories: string[] = [];
const password = 'test-CMS-password-that-is-never-reported';
const expiredGrant = 'e'.repeat(43);
const complete = `ONEASTER_CONTENT_ORIGIN=http://127.0.0.1:4192\nCMS_EMAIL=owner@example.test\nCMS_PASSWORD=${password}\nCMS_EXPIRED_PREVIEW_GRANT=${expiredGrant}\n`;

afterEach(() => {
  vi.unstubAllEnvs();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
function previewFile(contents = complete) {
  const directory = mkdtempSync(join(tmpdir(), 'oneaster-real-preview-'));
  directories.push(directory);
  const path = join(directory, 'cms.env');
  writeFileSync(path, contents, { mode: 0o600 });
  vi.stubEnv('ONEASTER_REAL_CMS_ACCESS_FILE', path);
  vi.stubEnv('ONEASTER_REAL_PREVIEW_SLUG', 'sample-model');
  vi.stubEnv('ONEASTER_REAL_PREVIEW_DRAFT_TEXT', 'Visible draft acceptance marker');
  return path;
}
test('preview is collected only when explicitly enabled in the English desktop project', () => {
  vi.stubEnv('ONEASTER_REAL_PREVIEW', '');
  expect(realServiceTestIgnore('en', 'desktop')).toContain('**/preview.real.ts');
  vi.stubEnv('ONEASTER_REAL_PREVIEW', 'true');
  vi.stubEnv('ONEASTER_REAL_LOCALES', 'en,zh');
  expect(realServiceTestIgnore('en', 'desktop')).not.toContain('**/preview.real.ts');
  for (const [locale, viewport] of [
    ['en', 'mobile'],
    ['zh', 'desktop'],
    ['zh', 'mobile'],
  ])
    expect(realServiceTestIgnore(locale, viewport)).toContain('**/preview.real.ts');
});
test('published documentation is collected once in the English desktop project', () => {
  expect(realServiceTestIgnore('en', 'desktop')).not.toContain('**/documentation.real.ts');
  for (const [locale, viewport] of [
    ['en', 'mobile'],
    ['zh', 'desktop'],
    ['zh', 'mobile'],
  ])
    expect(realServiceTestIgnore(locale, viewport)).toContain('**/documentation.real.ts');
});
test('preview cannot silently exclude its collection locale', () => {
  vi.stubEnv('ONEASTER_REAL_PREVIEW', 'true');
  vi.stubEnv('ONEASTER_REAL_LOCALES', 'zh');
  expect(() => realServiceTestIgnore('zh', 'desktop')).toThrow('requires the en locale');
});
test('opaque preview uses owned mode-0600 CMS API credentials without a signing secret', () => {
  previewFile(complete.replace(`CMS_PASSWORD=${password}`, `export CMS_PASSWORD="${password}"`));
  expect(readRealPreviewConfig()).toMatchObject({
    cmsOrigin: 'http://127.0.0.1:4192',
    email: 'owner@example.test',
    password,
    expiredGrant,
    slug: 'sample-model',
    locale: 'en',
    draftText: 'Visible draft acceptance marker',
  });
});
test('preview selects a Chinese draft independently of its English collection project', () => {
  previewFile();
  vi.stubEnv('ONEASTER_REAL_PREVIEW_LOCALE', 'zh');
  expect(readRealPreviewConfig().locale).toBe('zh');
});
test.each(['', 'en_US', '../zh', 'zh?grant=secret'])(
  'invalid preview locale %j never chooses a fallback',
  (locale) => {
    previewFile();
    vi.stubEnv('ONEASTER_REAL_PREVIEW_LOCALE', locale);
    expect(() => readRealPreviewConfig()).toThrow('ONEASTER_REAL_PREVIEW_LOCALE');
  },
);
test('readable-by-others CMS credentials fail without disclosing values', () => {
  chmodSync(previewFile(), 0o644);
  expect(() => readRealPreviewConfig()).toThrow('0600');
  try {
    readRealPreviewConfig();
  } catch (error) {
    expect(String(error)).not.toContain(password);
  }
});
test.each([
  complete.replace(`CMS_PASSWORD=${password}\n`, ''),
  `${complete}CMS_PASSWORD=${password}\n`,
  complete.replace(`CMS_PASSWORD=${password}`, `CMS_PASSWORD="${password}`),
  complete.replace(expiredGrant, 'not-an-opaque-grant'),
  `${complete}UNREGISTERED=value\n`,
])('missing, duplicate, malformed or unknown CMS credentials fail without fallback', (contents) => {
  previewFile(contents);
  expect(() => readRealPreviewConfig()).toThrow();
});
test('an absent model or acceptance marker never selects a different subject', () => {
  previewFile();
  vi.stubEnv('ONEASTER_REAL_PREVIEW_SLUG', '');
  expect(() => readRealPreviewConfig()).toThrow('ONEASTER_REAL_PREVIEW_SLUG');
  vi.stubEnv('ONEASTER_REAL_PREVIEW_SLUG', 'sample-model');
  vi.stubEnv('ONEASTER_REAL_PREVIEW_DRAFT_TEXT', '');
  expect(() => readRealPreviewConfig()).toThrow('ONEASTER_REAL_PREVIEW_DRAFT_TEXT');
});
test('CMS account, opaque grants and cookie values never remain in diagnostics', () => {
  previewFile();
  const output = redactRealServiceText(
    `password=${password} expired=${expiredGrant} cookie=oneaster.content-preview=${'a'.repeat(43)}; HttpOnly https://app.example/api/content-preview?grant=${'a'.repeat(43)}`,
  );
  expect(output).not.toContain(password);
  expect(output).not.toContain(expiredGrant);
  expect(output).not.toContain('a'.repeat(43));
  expect(output).toContain('https://app.example/api/content-preview');
});
