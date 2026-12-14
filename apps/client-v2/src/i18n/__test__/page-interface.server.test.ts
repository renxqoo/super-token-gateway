import { headers } from 'next/headers';
import { beforeEach, expect, test, vi } from 'vitest';
import { ContentReadError } from '../../lib/content/server';
import { ContentEmpty } from '../../components/content/content-empty';
import { getPageInterface, RouteMessages } from '../server';
import { readInterface, readLanguagePublication } from '../service/read-interface.server';
import { readPublishedTestMessages } from '../testing/published-messages';

vi.mock('next/headers', () => ({ headers: vi.fn() }));
vi.mock('../service/read-interface.server', async (original) => ({
  ...(await original<object>()),
  readInterface: vi.fn(),
  readLanguagePublication: vi.fn(),
}));

function publication(locale = 'en') {
  return {
    locale,
    revision: 'a'.repeat(64),
    initialized: true,
    languages: {
      defaultLocale: 'en',
      locales: [
        {
          code: 'en',
          htmlLang: 'en',
          label: 'English',
          shortLabel: 'EN',
          direction: 'ltr' as const,
        },
        {
          code: 'zh',
          htmlLang: 'zh-CN',
          label: '简体中文',
          shortLabel: '中',
          direction: 'ltr' as const,
        },
      ],
    },
    messages: readPublishedTestMessages(locale === 'zh' ? 'zh' : 'en'),
    site: null,
    navigationMenus: { 'site-header': null },
    legalLinks: [],
  };
}

beforeEach(() => {
  vi.mocked(readLanguagePublication)
    .mockReset()
    .mockRejectedValue(new ContentReadError('unavailable'));
  vi.mocked(readInterface)
    .mockReset()
    .mockImplementation((locale) => Promise.resolve(publication(locale)));
  vi.mocked(headers)
    .mockReset()
    .mockResolvedValue(
      new Headers({
        'x-oneaster-request-path': '/zh/models/demo-orion-text-v1?catalog=%2Fmodels&_rsc=transient',
      }),
    );
});

test('page initialization returns the requested published language and its messages', async () => {
  const result = await getPageInterface('zh');
  expect(result.locale).toBe('zh');
  expect(result.messages).toHaveProperty(
    'auth.login.title',
    readPublishedTestMessages('zh').auth.login.title,
  );
  expect(readInterface).toHaveBeenCalledWith(undefined, 'zh');
  expect(headers).not.toHaveBeenCalled();
});

test('default-language initialization uses its unqualified published interface', async () => {
  expect((await getPageInterface()).locale).toBe('en');
  expect(readInterface).toHaveBeenCalledExactlyOnceWith();
});

test.each(['default', 'localized'] as const)(
  'regression: a %s interface timeout keeps the requested page renderable',
  async (source) => {
    vi.mocked(readInterface).mockImplementation((locale) => {
      if (source === 'default' || locale === 'zh')
        return Promise.reject(new ContentReadError('unavailable'));
      return Promise.resolve(publication());
    });
    expect(await getPageInterface('zh')).toMatchObject({ locale: 'zh', messages: {}, site: null });
    expect(headers).not.toHaveBeenCalled();
  },
);

test('a missing interface publication leaves CMS content empty', async () => {
  vi.mocked(readInterface).mockRejectedValue(new ContentReadError('not-found'));
  expect(await getPageInterface('en')).toMatchObject({ locale: 'en', messages: {}, site: null });
});

test('an unpublished language keeps the framework missing-page control without reading its interface', async () => {
  await expect(getPageInterface('unknown')).rejects.toMatchObject({
    digest: 'NEXT_HTTP_ERROR_FALLBACK;404',
  });
  expect(readInterface).not.toHaveBeenCalledWith('unknown');
});

test('unexpected application defects remain visible', async () => {
  const error = new Error('Unexpected application defect');
  vi.mocked(readInterface).mockRejectedValue(error);
  await expect(getPageInterface('en')).rejects.toBe(error);
  expect(headers).not.toHaveBeenCalled();
});

test('regression: a CMS outage keeps the requested page renderable without invented content', async () => {
  vi.mocked(readInterface).mockRejectedValue(new ContentReadError('unavailable'));
  const result = await getPageInterface('fa');
  expect(result.locale).toBe('fa');
  expect(result.languages.locales).toContainEqual(
    expect.objectContaining({ code: 'fa', direction: 'rtl' }),
  );
  expect(result.messages).toEqual({});
  expect(result.site).toBeNull();
  expect(result.navigationMenus).toEqual({ 'site-header': null });
  expect(result.legalLinks).toEqual([]);
});

test('a failed localized interface preserves the healthy published language configuration', async () => {
  vi.mocked(readInterface).mockImplementation((locale) =>
    locale === 'zh'
      ? Promise.reject(new ContentReadError('unavailable'))
      : Promise.resolve(publication()),
  );
  expect((await getPageInterface('zh')).languages).toEqual(publication().languages);
});

test('missing messages still respect disabled languages when published languages remain available', async () => {
  vi.mocked(readInterface).mockRejectedValue(new ContentReadError('invalid-response'));
  vi.mocked(readLanguagePublication).mockResolvedValue(publication().languages);
  await expect(getPageInterface('fa')).rejects.toMatchObject({
    digest: 'NEXT_HTTP_ERROR_FALLBACK;404',
  });
});

test('an unavailable console publication does not mount an unusable shell', async () => {
  vi.mocked(readInterface).mockRejectedValue(new ContentReadError('unavailable'));
  const route = await RouteMessages({
    scope: 'console',
    params: Promise.resolve({ locale: 'en' }),
    children: 'Console',
  });
  expect(route.type).toBe(ContentEmpty);
});
