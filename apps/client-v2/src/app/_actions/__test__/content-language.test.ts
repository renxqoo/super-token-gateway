import { beforeEach, expect, test, vi } from 'vitest';
import { headers } from 'next/headers';
import { getInterfaceLanguages } from '../../../i18n/server';

import { getPublishedModel } from '../../../modules/models/server';
import { ContentReadError } from '../../../lib/content/server';
import { resolveContentLanguageAction } from '../content';

vi.mock('../../../i18n/server', () => ({ getInterfaceLanguages: vi.fn() }));
vi.mock('../../../modules/models/server', () => ({ getPublishedModel: vi.fn() }));
vi.mock('next/headers', () => ({ headers: vi.fn() }));

beforeEach(() => {
  vi.mocked(headers).mockResolvedValue(new Headers({ 'x-oneaster-request-path': '/en/models' }));
  vi.mocked(getInterfaceLanguages).mockResolvedValue({
    defaultLocale: 'en',
    locales: [
      { code: 'en', label: 'English', shortLabel: 'EN', htmlLang: 'en', direction: 'ltr' },
      { code: 'zh', label: '中文', shortLabel: '中', htmlLang: 'zh-CN', direction: 'ltr' },
    ],
  });
  vi.mocked(getPublishedModel).mockReset();
});

test('missing model translation selects its target-language catalog without serving the wrong language', async () => {
  vi.mocked(getPublishedModel).mockRejectedValue(new ContentReadError('not-found'));
  expect(
    await resolveContentLanguageAction('zh', '/models/only-english?catalog=chat#usage'),
  ).toEqual({ ok: true, href: '/models' });
  expect(getPublishedModel).toHaveBeenCalledExactlyOnceWith('zh', 'only-english');
  expect(getInterfaceLanguages).toHaveBeenCalledWith('en');
});

test('available translations keep their path, query and anchor while source failures keep the current page', async () => {
  expect(await resolveContentLanguageAction('zh', '/models/published?catalog=chat#usage')).toEqual({
    ok: true,
    href: '/models/published?catalog=chat#usage',
  });
  vi.mocked(getPublishedModel).mockRejectedValue(new ContentReadError('unavailable'));
  expect(await resolveContentLanguageAction('zh', '/models/published')).toEqual({ ok: false });
});

test.each([
  'https://other.test/models',
  '//other.test/models',
  '/models/../secret\\path',
  '/models/unsafe%2Fname',
  '/models/%2e%2e/private',
  '/models/a%5cb',
  '/%2foutside.test',
  '/models/%00x',
  '/models/%ZZ',
])('rejects an unsafe language navigation target %s', async (href) => {
  expect(await resolveContentLanguageAction('zh', href)).toEqual({ ok: false });
  expect(getPublishedModel).not.toHaveBeenCalled();
});

test('disabled languages cannot initiate a model lookup', async () => {
  expect(await resolveContentLanguageAction('fr', '/models/published')).toEqual({ ok: false });
  expect(getPublishedModel).not.toHaveBeenCalled();
});

test('an interface language resolution failure keeps the current page', async () => {
  vi.mocked(getInterfaceLanguages).mockRejectedValueOnce(new ContentReadError('unavailable'));
  expect(await resolveContentLanguageAction('zh', '/models/getting-started')).toEqual({
    ok: false,
  });
});
