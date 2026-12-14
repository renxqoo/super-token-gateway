import { publishedNavigationFixture } from '../../modules/site/testing';
import { beforeEach, expect, test, vi } from 'vitest';
import { ContentReadError, readPublicEnvelope } from '../../lib/content/server';
import { getInterfacePublication, getLanguagePublication, getLocaleMessages } from '../server';
import { readPublishedTestMessages } from '../testing/published-messages';
import { NextRequest } from 'next/server';
import proxy from '../../proxy';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isRecord } from '../../lib/validation';
const publishedSeeds: unknown = JSON.parse(
  readFileSync(resolve('docs/contracts/ui-message-seeds.json'), 'utf8'),
);
if (!isRecord(publishedSeeds) || !isRecord(publishedSeeds.locales))
  throw new Error('Invalid published test seed');
const publishedMessages = publishedSeeds.locales.en;
vi.mock('../../lib/content/server', async (original) => ({
  ...(await original<object>()),
  readPublicEnvelope: vi.fn(),
}));
const italian = {
  code: 'it',
  label: 'Italiano',
  shortLabel: 'IT',
  htmlLang: 'it',
  direction: 'ltr' as const,
};
const languages = { defaultLocale: 'it', locales: [italian] };
function publication(changes: Record<string, unknown> = {}) {
  return {
    contractVersion: 'oneaster-public.v3' as const,
    locale: 'it',
    revision: 'a'.repeat(64),
    data: {
      languages,
      initialized: false,
      navigationMenus: { 'site-header': null },
      legalLinks: [],
      messages: readPublishedTestMessages('en'),
      site: null,
      ...changes,
    },
  };
}
beforeEach(() => {
  vi.mocked(readPublicEnvelope).mockReset().mockResolvedValue(publication());
});
test.each(['it', 'en'])(
  'regression: missing legalLinks does not invalidate the %s interface or its messages',
  async (locale) => {
    const english = {
      code: 'en',
      label: 'English',
      shortLabel: 'EN',
      htmlLang: 'en',
      direction: 'ltr' as const,
    };
    const messages = { auth: { login: { title: 'Published login' } } };
    vi.mocked(readPublicEnvelope).mockImplementation((_path, query = {}) => {
      const response = publication({
        languages: { defaultLocale: 'it', locales: [italian, english] },
        messages,
      });
      Reflect.deleteProperty(response.data, 'legalLinks');
      return Promise.resolve({ ...response, locale: String(query.locale ?? 'it') });
    });
    expect(await getLocaleMessages(locale)).toEqual(messages);
    expect(await getInterfacePublication(locale)).toMatchObject({
      locale,
      navigationMenus: { 'site-header': null },
      legalLinks: [],
      site: null,
    });
  },
);
test('published legalLinks retain their exact English targets in the interface', async () => {
  const legalLinks = [
    { slug: 'terms', title: 'Terms of Service', locale: 'en', canonicalPath: '/en/legal/terms' },
  ];
  vi.mocked(readPublicEnvelope).mockResolvedValue({
    ...publication({
      languages: {
        defaultLocale: 'en',
        locales: [
          { code: 'en', label: 'English', shortLabel: 'EN', htmlLang: 'en', direction: 'ltr' },
        ],
      },
      legalLinks,
    }),
    locale: 'en',
  });
  expect((await getInterfacePublication('en')).legalLinks).toEqual(legalLinks);
});
test('invalid legalLinks are omitted without discarding the published messages', async () => {
  vi.mocked(readPublicEnvelope).mockResolvedValue(publication({ legalLinks: null }));
  expect((await getInterfacePublication('it')).legalLinks).toEqual([]);
  expect(await getLocaleMessages('it')).toEqual(readPublishedTestMessages('en'));
});
test('adding API connection URLs does not make a public route return 503', async () => {
  vi.mocked(readPublicEnvelope).mockResolvedValue(
    publication({
      messages: publishedMessages,
    }),
  );
  const response = await proxy(new NextRequest('https://oneaster.test/models'));
  expect(response.status).toBe(200);
  expect(response.headers.get('x-middleware-rewrite')).toBe('https://oneaster.test/en/models');
  expect(readPublicEnvelope).toHaveBeenCalledWith('/v1/public/interface', {}, { locale: 'en' });
});
test('the interface aggregate delivers CMS-only languages and a complete message bundle', async () => {
  expect(await getLanguagePublication()).toEqual(languages);
  expect(await getLocaleMessages('it')).toEqual(readPublishedTestMessages('en'));
  expect(readPublicEnvelope).not.toHaveBeenCalledWith('/v1/public/interface', { locale: 'it' });
});
test('missing model-directory messages do not make other routes unavailable', async () => {
  const messages = structuredClone(readPublishedTestMessages('en'));
  Reflect.deleteProperty(messages.catalog, 'directory');
  vi.mocked(readPublicEnvelope).mockResolvedValue(publication({ messages }));
  const response = await proxy(new NextRequest('https://oneaster.test/it'));
  expect(response.status).toBe(200);
  expect(await getLanguagePublication()).toEqual(languages);
  expect(await getLocaleMessages('it')).toEqual(messages);
});
test('missing shared translation keys remain usable as a partial CMS message bundle', async () => {
  const messages = { catalog: { title: 'Published catalog' } };
  vi.mocked(readPublicEnvelope).mockResolvedValue(publication({ messages }));
  expect(await getLocaleMessages('it')).toEqual(messages);
});
test('language routing does not depend on unrelated published message keys', async () => {
  vi.mocked(readPublicEnvelope).mockResolvedValue(publication({ messages: {} }));
  const response = await proxy(new NextRequest('https://oneaster.test/models'));
  expect(response.status).toBe(200);
  expect(response.headers.get('x-middleware-rewrite')).toBe('https://oneaster.test/en/models');
});
test('regression: default-language messages survive a redundant locale read failure', async () => {
  vi.mocked(readPublicEnvelope).mockImplementation((_path, query = {}) => {
    if (query.locale !== undefined) return Promise.reject(new ContentReadError('unavailable'));
    return Promise.resolve(publication());
  });
  expect(await getLocaleMessages('it')).toEqual(readPublishedTestMessages('en'));
  expect(readPublicEnvelope).toHaveBeenCalledExactlyOnceWith(
    '/v1/public/interface',
    {},
    { locale: 'it' },
  );
});
test('a second language uses its own published messages', async () => {
  const english = {
    code: 'en',
    label: 'English',
    shortLabel: 'EN',
    htmlLang: 'en',
    direction: 'ltr' as const,
  };
  const defaultMessages = structuredClone(readPublishedTestMessages('en'));
  const italianMessages = structuredClone(defaultMessages);
  italianMessages.auth.login.title = 'Italian login';
  const multilingual = { defaultLocale: 'en', locales: [english, italian] };
  vi.mocked(readPublicEnvelope).mockImplementation((_path, query = {}) =>
    Promise.resolve({
      ...publication({
        languages: multilingual,
        messages: query.locale === 'it' ? italianMessages : defaultMessages,
      }),
      locale: query.locale === 'it' ? 'it' : 'en',
    }),
  );
  expect(await getLocaleMessages('it')).toEqual(italianMessages);
  expect(readPublicEnvelope).toHaveBeenCalledWith('/v1/public/interface', { locale: 'it' });
});
test('an unqualified interface cannot claim a locale different from its published default', async () => {
  const english = {
    code: 'en',
    label: 'English',
    shortLabel: 'EN',
    htmlLang: 'en',
    direction: 'ltr' as const,
  };
  vi.mocked(readPublicEnvelope).mockResolvedValue(
    publication({ languages: { defaultLocale: 'en', locales: [english, italian] } }),
  );
  await expect(getLanguagePublication()).rejects.toMatchObject({ reason: 'invalid-response' });
});
test('an existing CMS publication without support messages still serves language routing and shared messages', async () => {
  const messages = structuredClone(readPublishedTestMessages('en'));
  Reflect.deleteProperty(messages, 'support');
  vi.mocked(readPublicEnvelope).mockResolvedValue(publication({ messages }));
  const response = await proxy(new NextRequest('https://oneaster.test/models'));
  expect(response.status).toBe(200);
  expect(response.headers.get('x-middleware-rewrite')).toBe('https://oneaster.test/en/models');
  expect(await getLocaleMessages('it')).toEqual(messages);
  expect(readPublicEnvelope).not.toHaveBeenCalledWith('/v1/public/interface', { locale: 'it' });
});
test.each([{}, { title: 'Incomplete support messages' }, { title: '<script>Support</script>' }])(
  'partial support messages remain available for key fallback',
  async (support) => {
    const messages = structuredClone(readPublishedTestMessages('en'));
    Reflect.set(messages, 'support', support);
    vi.mocked(readPublicEnvelope).mockResolvedValue(publication({ messages }));
    const response = await proxy(new NextRequest('https://oneaster.test/models'));
    expect(response.status).toBe(200);
    const published = await getLocaleMessages('it');
    expect(published).toHaveProperty('support', support);
    expect(published).toHaveProperty('auth.login.title', messages.auth.login.title);
  },
);
test.each(['configuration', 'unavailable', 'invalid-response', 'not-found'] as const)(
  'a %s failure cannot silently become another content publication',
  async (reason) => {
    vi.mocked(readPublicEnvelope).mockRejectedValue(new ContentReadError(reason));
    await expect(getLanguagePublication()).rejects.toMatchObject({ reason });
    await expect(getLocaleMessages('it')).rejects.toMatchObject({ reason });
  },
);
test('a missing CMS publication keeps page routing usable without CMS content', async () => {
  vi.mocked(readPublicEnvelope).mockRejectedValue(new ContentReadError('configuration'));
  const response = await proxy(new NextRequest('https://oneaster.test/models'));
  expect(response.status).toBe(200);
  expect(response.headers.get('location')).toBeNull();
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('x-middleware-request-x-next-intl-locale')).toBe('en');
});
test.each([
  { defaultLocale: 'en', locales: [italian] },
  { defaultLocale: 'it', locales: [{ ...italian, direction: 'sideways' }] },
  { defaultLocale: 'it', locales: [italian, italian] },
])('malformed languages reject the entire aggregate', async (value) => {
  vi.mocked(readPublicEnvelope).mockResolvedValue(publication({ languages: value }));
  await expect(getLanguagePublication()).rejects.toMatchObject({ reason: 'invalid-response' });
});
test.each([
  { initialized: 'yes' },
  { site: [] },
  {
    messages: {
      ...readPublishedTestMessages('en'),
      auth: { ...readPublishedTestMessages('en').auth, password: 42 },
    },
  },
])('invalid CMS fields leave the remaining interface usable', async (change) => {
  vi.mocked(readPublicEnvelope).mockResolvedValue(publication(change));
  const result = await getInterfacePublication('it');
  expect(result.languages).toEqual(languages);
  if ('messages' in change) expect(result.messages).toEqual({});
  else expect(result.messages).toEqual(readPublishedTestMessages('en'));
  if ('site' in change) expect(result.site).toBeNull();
  if ('initialized' in change) expect(result.initialized).toBe(false);
});
test('an invalid ICU message is left to next-intl for key fallback and warning', async () => {
  const messages = structuredClone(readPublishedTestMessages('en'));
  messages.auth.password = '{unexpected}';
  vi.mocked(readPublicEnvelope).mockResolvedValue(publication({ messages }));
  expect(await getLocaleMessages('it')).toEqual(messages);
});
test('the default interface read has no caller-owned frozen publication argument', async () => {
  await getLanguagePublication();
  expect(readPublicEnvelope).toHaveBeenCalledExactlyOnceWith('/v1/public/interface', {});
});

test.each([null, { ...publishedNavigationFixture(), items: [] }, publishedNavigationFixture()])(
  'the interface preserves independent published navigation including null and explicit empty',
  async (menu) => {
    vi.mocked(readPublicEnvelope).mockResolvedValue(
      publication({ navigationMenus: { 'site-header': menu } }),
    );
    expect(await getInterfacePublication('it')).toMatchObject({
      site: null,
      navigationMenus: { 'site-header': menu },
    });
  },
);

const invalidNavigationRows: [string, Record<string, unknown>][] = [
  ['invalid item UUID', { id: 'home' }],
  ['bad target', { target: 'parent' }],
  ['missing target', { target: undefined }],
  ['unknown row field', { enabled: true }],
  ['bad variant', { link: { kind: 'redirect', label: 'Bad', path: '/models' } }],
  [
    'mixed variant',
    { link: { kind: 'internal', label: 'Bad', path: '/models', url: 'https://example.test' } },
  ],
  ['blank label', { link: { kind: 'internal', label: ' ', path: '/models' } }],
  ['insecure URL', { link: { kind: 'external', label: 'Bad', url: 'http://example.test' } }],
  [
    'credential URL',
    { link: { kind: 'external', label: 'Bad', url: 'https://user:pass@example.test' } },
  ],
  ['script URL', { link: { kind: 'external', label: 'Bad', url: 'javascript:alert(1)' } }],
  ['traversal', { link: { kind: 'internal', label: 'Bad', path: '/safe/%2e%2e/private' } }],
  ['encoded whitespace', { link: { kind: 'internal', label: 'Bad', path: '/safe/%20private' } }],
  [
    'null optional anchor',
    { link: { kind: 'internal', label: 'Bad', path: '/models', anchor: null } },
  ],
  [
    'null optional section',
    { link: { kind: 'action', label: 'Bad', action: 'console', section: null } },
  ],
  ['unknown action', { link: { kind: 'action', label: 'Bad', action: 'logout' } }],
];

test.each([
  ['missing member', undefined],
  ['missing site-header', {}],
  ['unknown menu', { 'site-header': null, footer: null }],
  ['wrong key', { 'site-header': { ...publishedNavigationFixture(), key: 'other' } }],
  ['invalid menu UUID', { 'site-header': { ...publishedNavigationFixture(), id: 'menu' } }],
  [
    'invalid version UUID',
    { 'site-header': { ...publishedNavigationFixture(), versionId: 'version' } },
  ],
  [
    'invalid timestamp',
    { 'site-header': { ...publishedNavigationFixture(), updatedAt: 'yesterday' } },
  ],
  ['null timestamp', { 'site-header': { ...publishedNavigationFixture(), updatedAt: null } }],
  ['missing items', { 'site-header': { ...publishedNavigationFixture(), items: undefined } }],
  [
    'too many items',
    {
      'site-header': {
        ...publishedNavigationFixture(),
        items: Array(21).fill(publishedNavigationFixture().items[0]),
      },
    },
  ],
  [
    'duplicate rows',
    {
      'site-header': {
        ...publishedNavigationFixture(),
        items: [publishedNavigationFixture().items[0], publishedNavigationFixture().items[0]],
      },
    },
  ],
  ...invalidNavigationRows.map(([name, change]): [string, unknown] => [
    name,
    {
      'site-header': {
        ...publishedNavigationFixture(),
        items: [{ ...publishedNavigationFixture().items[0], ...change }],
      },
    },
  ]),
])(
  'malformed navigation %s is omitted while the published messages remain usable',
  async (_name, navigationMenus) => {
    vi.mocked(readPublicEnvelope).mockResolvedValue(publication({ navigationMenus }));
    expect(await getInterfacePublication('it')).toMatchObject({
      navigationMenus: { 'site-header': null },
      messages: readPublishedTestMessages('en'),
    });
  },
);

test('regression: a missing CMS navigation field preserves the published messages and page content', async () => {
  const messages = { auth: { login: { title: 'Published login' } } };
  const response = publication({ messages });
  Reflect.deleteProperty(response.data, 'navigationMenus');
  vi.mocked(readPublicEnvelope).mockResolvedValue(response);
  expect(await getLocaleMessages('it')).toEqual(messages);
  expect(await getInterfacePublication('it')).toMatchObject({
    locale: 'it',
    navigationMenus: { 'site-header': null },
  });
});
