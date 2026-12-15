import { publishedNavigationFixture } from '../../modules/site/testing';
import { SiteHeader } from '../../components/layout/site-header';
import type { ReactNode } from 'react';
import { useLocale } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, test, vi } from 'vitest';
import LocalizedLayout from '../../app/[locale]/layout';
import { readInterface } from '../service/read-interface.server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertLocaleMessages } from '../message-contract';
import { isRecord } from '../../lib/validation';
import { Wordmark } from '../../components/layout/wordmark';
import { ContentReadError } from '../../lib/content/server';

const publishedSeeds: unknown = JSON.parse(
  readFileSync(resolve('docs/contracts/ui-message-seeds.json'), 'utf8'),
);
if (!isRecord(publishedSeeds) || !isRecord(publishedSeeds.locales))
  throw new Error('Message seed must contain locale publications');
const publishedEnglish = publishedSeeds.locales.en;
assertLocaleMessages(publishedEnglish);
const englishMessages = publishedEnglish;

test('regression: the persistent locale layout does not serialize console and studio messages to every page', async () => {
  const layout = await LocalizedLayout({
    params: Promise.resolve({ locale: 'fa' }),
    children: 'Published content',
  });
  const htmlChildren = Array.isArray(layout.props.children)
    ? layout.props.children
    : [layout.props.children];
  const body = htmlChildren.find(
    (
      child: unknown,
    ): child is { type: string; props: { children: { props: { initialMessages: unknown } } } } =>
      typeof child === 'object' && child !== null && 'type' in child && child.type === 'body',
  );
  const provider = body?.props.children;
  expect(provider?.props.initialMessages).toEqual({
    site: publishedEnglish.site,
    headerMenu: publishedEnglish.headerMenu,
    siteFooter: publishedEnglish.siteFooter,
    consent: publishedEnglish.consent,
    auth: publishedEnglish.auth,
  });
});

const content = vi.hoisted(() => ({ site: vi.fn() }));
vi.mock('next/font/local', () => ({ default: () => ({ className: 'inter' }) }));
vi.mock('../../modules/site/server', () => ({ getPublishedSite: content.site }));
vi.mock('next/navigation', async (original) => ({
  ...(await original<object>()),
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock('../../lib/navigation', () => ({
  Link: ({
    children,
    href,
    prefetch: _prefetch,
    ...props
  }: {
    children: ReactNode;
    href: string;
    prefetch?: boolean;
  }) => {
    const locale = useLocale();
    return (
      <a {...props} href={locale === 'en' ? href : `/${locale}${href === '/' ? '' : href}`}>
        {children}
      </a>
    );
  },
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => '/docs',
  getPathname: () => '/fa/docs',
}));
vi.mock('../service/read-interface.server', async (original) => ({
  ...(await original<object>()),
  readInterface: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(readInterface)
    .mockReset()
    .mockResolvedValue({
      locale: 'fa',
      revision: 'a'.repeat(64),
      initialized: true,
      languages: {
        defaultLocale: 'fa',
        locales: [
          { code: 'fa', label: 'فارسی', shortLabel: 'FA', htmlLang: 'fa', direction: 'rtl' },
        ],
      },
      messages: publishedEnglish,
      site: null,
      navigationMenus: { 'site-header': null },
      legalLinks: [],
    });
  content.site.mockReset().mockResolvedValue(site());
});

test('a newly published language controls server HTML and reaches the client provider', async () => {
  const layout = await LocalizedLayout({
    params: Promise.resolve({ locale: 'fa' }),
    children: 'Published content',
  });
  const html = renderToStaticMarkup(layout);
  expect(html).toContain('<html lang="fa" dir="rtl"');
  expect(html).toContain('data-theme="light"');
  expect(html).toContain('Published content');
  expect(readInterface).toHaveBeenCalledExactlyOnceWith(undefined, 'fa');
});

test('a disabled URL language is not rendered in the default or a demonstration language', async () => {
  await expect(
    LocalizedLayout({ params: Promise.resolve({ locale: 'en' }), children: 'Incorrect content' }),
  ).rejects.toThrow();
  expect(readInterface).not.toHaveBeenCalledWith('en');
  expect(content.site).not.toHaveBeenCalled();
});

test('a message failure prevents a partially translated page from being returned', async () => {
  vi.mocked(readInterface).mockRejectedValue(new Error('Invalid published messages'));
  await expect(
    LocalizedLayout({ params: Promise.resolve({ locale: 'fa' }), children: 'Incorrect content' }),
  ).rejects.toThrow('Invalid published messages');
});

test('an enabled English CMS publication renders its locale at request time', async () => {
  vi.mocked(readInterface).mockResolvedValue({
    locale: 'en',
    revision: 'a'.repeat(64),
    initialized: true,
    languages: {
      defaultLocale: 'en',
      locales: [
        { code: 'en', label: 'English', shortLabel: 'EN', htmlLang: 'en', direction: 'ltr' },
      ],
    },
    messages: publishedEnglish,
    site: null,
    navigationMenus: { 'site-header': null },
    legalLinks: [],
  });
  const html = renderToStaticMarkup(
    await LocalizedLayout({
      params: Promise.resolve({ locale: 'en' }),
      children: 'Published English content',
    }),
  );
  expect(html).toContain('<html lang="en" dir="ltr"');
  expect(html).toContain('Published English content');
  expect(readInterface).toHaveBeenCalledExactlyOnceWith(undefined, 'en');
});

function site() {
  const labels = englishMessages.site;
  return {
    brand: {
      name: 'OneAster',
      tagline: 'Published brand description',
      logo: {
        url: 'https://media.oneaster.test/brand.png',
        alt: '',
        width: 32,
        height: 32,
        mimeType: 'image/png',
        decorative: true,
      },
    },
    header: {
      consoleLink: { kind: 'action', label: labels.siteHeader.console, action: 'console' },
    },
    footer: { groups: [], copyright: labels.copyright, disclaimer: null },
    ui: {
      homeLabel: labels.homeLabel,
      skip: labels.skip,
      language: labels.language,
      openNavigation: labels.openNavigation,
      closeNavigation: labels.closeNavigation,
      mainNavigationLabel: labels.mainNavigationLabel,
      mobileNavigationLabel: labels.mobileNavigationLabel,
      account: labels.siteHeader.account,
      register: labels.siteHeader.register,
      statusPreview: labels.statusPreview,
      backToTop: labels.backToTop,
    },
  };
}

test.each(['unavailable', 'invalid-response', 'configuration'] as const)(
  'site publication %s does not prevent the locale shell or account content from rendering',
  async (reason) => {
    content.site.mockRejectedValue(new ContentReadError(reason));
    const html = renderToStaticMarkup(
      await LocalizedLayout({
        params: Promise.resolve({ locale: 'fa' }),
        children: (
          <>
            <Wordmark />
            Private account
          </>
        ),
      }),
    );
    expect(html).toContain('Private account');
    expect(html).toContain('OneAster');
    const document = new DOMParser().parseFromString(html, 'text/html');
    expect(document.querySelector('a')).toHaveAttribute('href', '/fa');
    expect(document.querySelector('a')).toHaveTextContent('OneAster');
    expect(html).not.toContain('https://media.oneaster.test/brand.png');
  },
);

test('localized layout keeps published navigation but omits the unconfigured documentation destination', async () => {
  const menu = publishedNavigationFixture('en');
  vi.mocked(readInterface).mockResolvedValue({
    locale: 'en',
    revision: 'a'.repeat(64),
    initialized: true,
    languages: {
      defaultLocale: 'en',
      locales: [
        { code: 'en', label: 'English', shortLabel: 'EN', htmlLang: 'en', direction: 'ltr' },
      ],
    },
    messages: publishedEnglish,
    site: null,
    legalLinks: [],
    navigationMenus: { 'site-header': menu },
  });
  content.site.mockResolvedValue(null);
  const html = renderToStaticMarkup(
    await LocalizedLayout({
      params: Promise.resolve({ locale: 'en' }),
      children: <SiteHeader authenticated={false} consoleHref="/login?next=%2Fconsole" />,
    }),
  );
  const document = new DOMParser().parseFromString(html, 'text/html');
  expect([...document.querySelectorAll('nav a')].map((link) => link.getAttribute('href'))).toEqual([
    '/',
    '/models',
    '/pricing',
  ]);
});
