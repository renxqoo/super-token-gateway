import { expect, test } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { publishedAgreements } from '../testing';
import { AgreementPage, agreementContents } from '..';
import { parseAgreement } from '../server';
import { parsePublicSeo } from '../../site/server';
import { TestLocaleProvider } from '../../../i18n/testing/locale-provider';

function detail() {
  const agreement = publishedAgreements().find((item) => item.slug === 'terms');
  if (!agreement) throw new Error('Missing agreement fixture');
  return { agreement };
}

test('published legal content renders the complete SSR document with stable unique section links', () => {
  const value = detail();
  value.agreement.content = {
    version: 1,
    children: [
      { type: 'heading', level: 2, children: [{ type: 'text', text: 'Scope' }] },
      {
        type: 'paragraph',
        children: [
          { type: 'text', text: '<complete body>' },
          {
            type: 'link',
            url: '/en/legal/refund-policy',
            children: [{ type: 'text', text: 'Refund Policy' }],
          },
        ],
      },
      { type: 'heading', level: 3, children: [{ type: 'text', text: 'Scope' }] },
    ],
  };
  const agreement = parseAgreement(value, 'en', 'terms');
  const html = renderToStaticMarkup(
    <TestLocaleProvider>
      <AgreementPage
        agreement={agreement}
        locale="en"
        updatedLabel="Updated November 9, 2026"
        contentsLabel="Page contents"
      />
    </TestLocaleProvider>,
  );
  const container = document.createElement('div');
  container.innerHTML = html;
  expect(container.querySelectorAll('h1')).toHaveLength(1);
  expect(container.querySelector('article')).toHaveAttribute('lang', 'en');
  expect(container.querySelector('time')).toHaveAttribute('datetime', '2026-11-09');
  expect(container.querySelector('h2')).toHaveAttribute('id', 'section-1');
  expect(container.querySelector('h3')).toHaveAttribute('id', 'section-2');
  expect(container.querySelectorAll('a[href="#section-2"]')).toHaveLength(2);
  expect(container.querySelector('details > summary')).toHaveTextContent('Page contents');
  expect(container.querySelector('aside nav')).toHaveAttribute('aria-label', 'Page contents');
  expect(html).toContain('&lt;complete body&gt;');
  expect(container.querySelector('article a[href="/legal/refund-policy"]')).toHaveTextContent(
    'Refund Policy',
  );
  expect(agreementContents(agreement.content).headingIds).toEqual({
    '0': 'section-1',
    '2': 'section-2',
  });
});

test('regression: Chinese agreement navigation is localized in SSR without changing the English source', () => {
  const agreement = parseAgreement(detail(), 'en', 'terms');
  const content = {
    version: 1 as const,
    children: [
      {
        type: 'paragraph' as const,
        children: [
          {
            type: 'link' as const,
            url: '/en/legal/privacy?view=full#choices',
            children: [{ type: 'text' as const, text: 'Privacy Policy' }],
          },
          {
            type: 'link' as const,
            url: 'https://docs.oneaster.ai/',
            children: [{ type: 'text' as const, text: 'Documentation' }],
          },
          {
            type: 'link' as const,
            url: '#section-1',
            children: [{ type: 'text' as const, text: 'Section' }],
          },
        ],
      },
    ],
  };
  agreement.content = content;
  const html = renderToStaticMarkup(
    <TestLocaleProvider initialLocale="zh">
      <AgreementPage
        agreement={agreement}
        locale="zh"
        updatedLabel={agreement.lastUpdated}
        contentsLabel="Contents"
      />
    </TestLocaleProvider>,
  );
  const container = document.createElement('div');
  container.innerHTML = html;
  expect(container.querySelector('article')).toHaveAttribute('lang', 'en');
  expect(container.querySelector('article')).toHaveAttribute('dir', 'ltr');
  expect(
    container.querySelector('a[href="/zh/legal/privacy?view=full#choices"]'),
  ).toHaveTextContent('Privacy Policy');
  expect(container.querySelector('a[href="https://docs.oneaster.ai/"]')).toHaveTextContent(
    'Documentation',
  );
  expect(container.querySelector('a[href="#section-1"]')).toHaveTextContent('Section');
  expect(content.children[0]?.children[0]?.url).toBe('/en/legal/privacy?view=full#choices');
});

test('CMS publications with explicitly empty SEO descriptions remain readable', () => {
  const value = detail();
  value.agreement.seo.description = '';
  expect(parseAgreement(value, 'en', 'terms').seo).toMatchObject({
    description: '',
    allowIndex: true,
  });
  expect(() => parsePublicSeo(value.agreement.seo, '/en/legal/terms')).toThrow('invalid-response');
});

test.each([undefined, null, false, 0, ' ', '\n'])(
  'invalid SEO description %j cannot masquerade as an omitted summary',
  (description) => {
    const value = detail();
    Reflect.set(value.agreement.seo, 'description', description);
    expect(() => parseAgreement(value, 'en', 'terms')).toThrow('invalid-response');
  },
);

test.each([
  '0000-01-01',
  '2026-02-30',
  '2025-02-29',
  '2026-13-01',
  '2026-2-01',
  '2026-11-09T00:00:00Z',
])('invalid business date %s cannot be displayed as a valid agreement', (lastUpdated) => {
  const value = detail();
  value.agreement.lastUpdated = lastUpdated;
  expect(() => parseAgreement(value, 'en', 'terms')).toThrow('invalid-response');
});

test.each([
  { slug: 'privacy' },
  { title: ' ' },
  { id: 'invalid' },
  { updatedAt: 'yesterday' },
  { contentLocales: ['en', 'en'] },
  { contentLocales: ['zh'] },
  { translations: [] },
  {
    content: {
      version: 1,
      children: [{ type: 'heading', level: 1, children: [{ type: 'text', text: 'Duplicate h1' }] }],
    },
  },
  {
    content: {
      version: 1,
      children: [{ type: 'paragraph', children: [{ type: 'text', text: ' ' }] }],
    },
  },
  {
    content: {
      version: 1,
      children: [
        {
          type: 'paragraph',
          children: [
            {
              type: 'link',
              url: 'javascript:alert(1)',
              children: [{ type: 'text', text: 'unsafe' }],
            },
          ],
        },
      ],
    },
  },
])('invalid agreement fields %j reject the response', (changes) => {
  const value = detail();
  Object.assign(value.agreement, changes);
  expect(() => parseAgreement(value, 'en', 'terms')).toThrow('invalid-response');
});

test.each([false, 0, ''])('malformed falsy SEO image %j cannot silently disappear', (image) => {
  const value = detail();
  Reflect.set(value.agreement.seo, 'image', image);
  expect(() => parseAgreement(value, 'en', 'terms')).toThrow('invalid-response');
});

test('English publication cannot masquerade as an unpublished Chinese translation', () => {
  expect(() => parseAgreement(detail(), 'zh', 'terms')).toThrow('invalid-response');
  const value = detail();
  const [english] = value.agreement.translations;
  if (!english) throw new Error('Missing translation');
  value.agreement.translations.push({
    ...english,
    locale: 'zh',
    canonicalPath: '/zh/legal/terms',
  });
  expect(() => parseAgreement(value, 'en', 'terms')).toThrow('invalid-response');
});
