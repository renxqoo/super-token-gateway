import { readPublishedTestMessages } from '../../../i18n/testing/published-messages';
import type * as ContentServer from '../../../lib/content/server';
import { describe, expect, test, vi } from 'vitest';
import { getInterfacePublication } from '../../../i18n/server';
import { publishedRecordFixture } from '../../models/testing';
import sample from '../testing/site.json';
import { getPublishedSite, parsePublishedSite, parsePublicAsset, parsePublicLink } from '../server';
vi.mock('../../../i18n/server', () => ({ getInterfacePublication: vi.fn() }));
const transport = vi.hoisted(() => ({
  read: vi.fn(),
  origin: vi.fn(() => 'https://content.example.test'),
}));
vi.mock('../../../lib/content/server', async (original) => ({
  ...(await original<typeof ContentServer>()),
  readContentJson: transport.read,
  readContentOrigin: transport.origin,
}));
function fixture() {
  return structuredClone(sample);
}
describe('published site contract', () => {
  test('reads the current site publication without site-owned navigation', async () => {
    const value = fixture();
    vi.mocked(getInterfacePublication).mockResolvedValue({
      locale: 'en',
      revision: 'a'.repeat(64),
      initialized: true,
      navigationMenus: { 'site-header': null },
      legalLinks: [],
      languages: { defaultLocale: 'en', locales: [] },
      messages: readPublishedTestMessages('en'),
      site: publishedRecordFixture(value, { seo: value.seo, translations: value.translations }),
    });
    const site = await getPublishedSite('en');
    expect(getInterfacePublication).toHaveBeenLastCalledWith('en');
    if (!site) throw new Error('Expected site');
    expect(site.header).not.toHaveProperty('navigation');
    expect(site.brand.name).toBe('OneAster');
  });
  test.each(['locale', 'version', 'brand', 'translations', 'seo'])(
    'rejects invalid %s instead of returning demo',
    (key) => {
      const value: Record<string, unknown> = fixture();
      value[key] = null;
      expect(() => parsePublishedSite(value, 'en')).toThrow();
    },
  );
  test.each([
    'javascript:alert(1)',
    '//evil.test',
    '/safe/../private',
    '/safe/%2e%2e/private',
    '/x%5cprivate',
    '/x%0aprivate',
    'https://user:pass@evil.test',
  ])('rejects dangerous link %s', (path) => {
    expect(() => parsePublicLink({ kind: 'internal', label: 'Read', path })).toThrow();
  });
  test('keeps query/hash on internal links and refuses unsupported actions', () => {
    expect(
      parsePublicLink({
        kind: 'internal',
        label: 'Read',
        path: '/docs?mode=full',
        anchor: 'request-format',
      }),
    ).toEqual({
      kind: 'internal',
      label: 'Read',
      path: '/docs?mode=full',
      anchor: 'request-format',
    });
    expect(() => parsePublicLink({ kind: 'action', label: 'Run', action: 'playground' })).toThrow();
  });
  test('resolves root-relative assets against content delivery, never frontend origin', () => {
    expect(
      parsePublicAsset({
        url: '/api/media/file/brand.png',
        width: 32,
        height: 32,
        mimeType: 'image/png',
        alt: 'Brand',
        decorative: false,
      }).url,
    ).toBe('https://content.example.test/api/media/file/brand.png');
  });
  test.each([
    { decorative: true, alt: 'Brand' },
    { decorative: false, alt: '' },
    { mimeType: 'image/svg+xml' },
    { width: 0 },
    { url: 'data:image/png;base64,eA==' },
  ])('rejects invalid public asset %j', (change) => {
    expect(() =>
      parsePublicAsset({
        url: 'https://media.example.test/logo.png',
        width: null,
        height: null,
        mimeType: 'image/png',
        alt: 'Brand',
        decorative: false,
        ...change,
      }),
    ).toThrow();
  });
  test('propagates transport failure without another read', async () => {
    vi.mocked(getInterfacePublication)
      .mockReset()
      .mockRejectedValue(new Error('interface unavailable'));
    await expect(getPublishedSite('en')).rejects.toThrow('interface unavailable');
    expect(getInterfacePublication).toHaveBeenCalledTimes(1);
  });
});

test('native nullable optional link metadata does not invalidate an otherwise configured link', () => {
  expect(parsePublicLink({ kind: 'internal', label: 'Docs', path: '/docs', anchor: null })).toEqual(
    { kind: 'internal', label: 'Docs', path: '/docs' },
  );
  expect(
    parsePublicLink({ kind: 'action', label: 'Console', action: 'console', section: null }),
  ).toEqual({ kind: 'action', label: 'Console', action: 'console' });
});
test('the published nonempty brand name remains authoritative', () => {
  const value = fixture();
  value.brand.name = 'Configured Brand';
  const site = parsePublishedSite(value, 'en');
  expect(site.brand.name).toBe('Configured Brand');
});
