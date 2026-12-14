import { render, screen, within } from '@testing-library/react';
import { expect, test } from 'vitest';
import { SitePublicationProvider, PublishedSocialLinks } from '../index';
import { parsePublishedSite } from '../server';
import { SiteFooter } from '../../../components/layout/site-footer';
import { TestLocaleProvider } from '../../../i18n/testing/locale-provider';
import sample from '../testing/site.json';

const first = {
  id: '00000000-0000-4000-8000-000000000001',
  label: 'Community',
  url: 'https://community.example.test/official',
  icon: null,
};
const second = {
  ...first,
  id: '00000000-0000-4000-8000-000000000002',
  label: 'GitHub',
  icon: {
    url: 'https://media.example.test/icon.png',
    alt: 'Community icon',
    width: 24,
    height: 24,
    mimeType: 'image/png',
    decorative: false,
  },
};
function parse(links: unknown) {
  const data = structuredClone(sample);
  Object.assign(data.footer, { socialLinks: links });
  return parsePublishedSite(data, 'en').footer.socialLinks;
}

test('published channels retain order and arbitrary platform names, with a decorative optional icon and safe external links', () => {
  const links = parse([second, first]);
  render(
    <TestLocaleProvider>
      <SitePublicationProvider
        site={{
          ...parsePublishedSite(sample, 'en'),
          apiBaseUrl: 'https://edge.example/v1',
          footer: {
            copyright: 'CMS',
            disclaimer: null,
            groups: [
              {
                id: 'help',
                title: 'Help',
                links: [
                  { kind: 'external', label: 'Service guide', url: 'https://guide.example/start' },
                ],
              },
            ],
          },
        }}
        navigationMenus={{ 'site-header': null }}
      >
        <SiteFooter
          legalLinks={<a href="/en/legal/terms">Terms</a>}
          modelDirectory={
            <nav>
              <a href="/models">Models</a>
            </nav>
          }
          socialLinks={<PublishedSocialLinks links={links} />}
        />
      </SitePublicationProvider>
    </TestLocaleProvider>,
  );
  const footer = within(screen.getByRole('contentinfo'));
  expect(footer.getAllByRole('link').map((element) => element.textContent)).toEqual([
    'OneAster',
    'GitHub',
    'Community',
    'Models',
    'Terms',
    'Service guide',
  ]);
  expect(footer.getByText('edge.example/v1')).toBeVisible();
  expect(footer.getByRole('link', { name: 'Service guide' })).toHaveAttribute(
    'href',
    'https://guide.example/start',
  );
  for (const label of ['GitHub', 'Community']) {
    const anchor = footer.getByRole('link', { name: label });
    expect(anchor).toHaveAttribute('href', 'https://community.example.test/official');
    expect(anchor).toHaveAttribute('target', '_blank');
    expect(anchor).toHaveAttribute('rel', 'noopener noreferrer');
  }
  expect(footer.getByRole('link', { name: 'GitHub' }).querySelector('img')).toHaveAttribute(
    'alt',
    '',
  );
  expect(footer.getByRole('navigation')).toHaveTextContent('Models');
  expect(footer.getByRole('link', { name: 'Terms' })).toHaveAttribute('href', '/en/legal/terms');
});

test('an empty publication has no social container or fabricated channels', () => {
  const { container } = render(<PublishedSocialLinks links={parse([])} />);
  expect(container).toBeEmptyDOMElement();
});

test.each([
  undefined,
  null,
  [first, first],
  [{ ...first, id: 'not-a-uuid' }],
  [{ ...first, label: ' ' }],
  [{ ...first, label: 'a'.repeat(257) }],
  [{ ...first, enabled: true }],
  Array.from({ length: 21 }, () => first),
])('rejects malformed published channel lists %j', (links) => {
  expect(() => parse(links)).toThrow();
});

test.each([
  'http://community.example.test',
  '/internal',
  '//community.example.test',
  'javascript:alert(1)',
  'https://user:pass@community.example.test',
  'https://community.example.test/with space',
  'https://community.example.test/\nsecret',
])('rejects an unsafe channel destination %s', (url) => {
  expect(() => parse([{ ...first, url }])).toThrow();
});

test('supports a full length label measured in characters rather than UTF-16 code units', () => {
  expect(parse([{ ...first, label: '👨‍👩‍👧‍👦'.repeat(256) }])[0]?.label).toBe('👨‍👩‍👧‍👦'.repeat(256));
});
