import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { SiteHeader } from '../site-header';
import { TestLocaleProvider } from '../../../i18n/testing/locale-provider';
import { ScopedMessagesProvider } from '../../../i18n/scoped-messages-provider';
import { SitePublicationProvider } from '../../../modules/site';
import { publishedNavigationFixture } from '../../../modules/site/testing';
import type * as Navigation from '../../../lib/navigation';

vi.mock('../../../lib/navigation', async (original) => ({
  ...(await original<typeof Navigation>()),
  usePathname: () => '/',
}));

test('missing search copy does not hide the published theme and model menu controls', () => {
  render(
    <TestLocaleProvider initialLocale="zh">
      <ScopedMessagesProvider
        messages={{ headerMenu: { theme: '更改外观', models: '浏览模型目录' } }}
      >
        <SitePublicationProvider
          site={null}
          navigationMenus={{ 'site-header': publishedNavigationFixture('zh') }}
        >
          <SiteHeader authenticated consoleHref="/console" />
        </SitePublicationProvider>
      </ScopedMessagesProvider>
    </TestLocaleProvider>,
  );
  expect(screen.getByRole('button', { name: '更改外观' })).toBeVisible();
  expect(screen.getByRole('button', { name: '浏览模型目录', expanded: false })).toBeVisible();
});

test('publishing creation adds the new destination to desktop and mobile navigation', () => {
  const locale = 'en';
  const menu = publishedNavigationFixture(locale);
  function Header({ enabled }: { enabled: boolean }) {
    const published = structuredClone(menu);
    if (enabled)
      published.items.splice(1, 0, {
        id: '30000000-0000-4000-8000-000000000005',
        link: { kind: 'internal', path: '/create', label: 'Published creative tools' },
        target: '_self',
      });
    return (
      <TestLocaleProvider initialLocale={locale}>
        <SitePublicationProvider site={null} navigationMenus={{ 'site-header': published }}>
          <SiteHeader authenticated={false} consoleHref="/console" />
        </SitePublicationProvider>
      </TestLocaleProvider>
    );
  }
  const { rerender } = render(<Header enabled={false} />);
  expect(screen.getByRole('navigation').querySelector(`a[href="/create"]`)).toBeNull();
  expect(screen.getByRole('navigation').querySelector(`a[href="/models"]`)).toBeInTheDocument();
  rerender(<Header enabled />);
  expect(
    within(screen.getByRole('navigation')).getByRole('link', {
      name: 'Published creative tools',
    }),
  ).toHaveAttribute('href', `/create`);
  fireEvent.click(screen.getByRole('button', { name: 'Open navigation', expanded: false }));
  expect(
    within(screen.getByRole('dialog')).getByRole('link', { name: 'Published creative tools' }),
  ).toHaveAttribute('href', `/create`);
});

test('filtered and repeated model destinations do not add extra dropdown stops', () => {
  const menu = publishedNavigationFixture();
  menu.items.push(
    { ...menu.items[1], id: 'duplicate' },
    {
      id: 'filtered',
      link: { kind: 'internal', path: '/models?category=audio', label: 'Audio' },
      target: '_self',
    },
    {
      id: 'anchor',
      link: { kind: 'internal', path: '/models', anchor: 'featured', label: 'Featured' },
      target: '_self',
    },
  );
  render(
    <TestLocaleProvider>
      <SitePublicationProvider site={null} navigationMenus={{ 'site-header': menu }}>
        <SiteHeader authenticated={false} consoleHref="/console" />
      </SitePublicationProvider>
    </TestLocaleProvider>,
  );
  const navigation = within(screen.getByRole('navigation'));
  expect(navigation.getByRole('link', { name: 'Audio' })).toHaveAttribute(
    'href',
    '/models?category=audio',
  );
  expect(navigation.getByRole('link', { name: 'Featured' })).toHaveAttribute(
    'href',
    '/models#featured',
  );
  expect(navigation.getAllByRole('button')).toHaveLength(1);
  expect(navigation.getByRole('button', { name: /models/i, expanded: false })).toBeVisible();
});
