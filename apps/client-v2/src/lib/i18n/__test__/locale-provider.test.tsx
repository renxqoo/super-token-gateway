import { expect, test } from 'vitest';

import { isLocale } from '../../../i18n/locale-registry';
import { resolveLocale } from '../../../i18n/resolve-locale';

test('locale guards reject unregistered and non-string values', () => {
  expect(isLocale('__proto__')).toBe(false);
  expect(isLocale('xx')).toBe(false);
  expect(isLocale(null)).toBe(false);
  expect(isLocale('en')).toBe(true);
});

test('invalid locale preferences resolve to the published default', () => {
  for (const value of [undefined, '__proto__', 'unknown', 5])
    expect(resolveLocale(value)).toBe('en');
  expect(resolveLocale('zh')).toBe('zh');
});
