import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { TestLocaleProvider } from '../../../i18n/testing/locale-provider';
import { SitePublicationProvider } from '../index';
import { publishedSiteFixture } from '../testing';
import { publishedNavigationFixture } from '../testing/navigation-menu';
import { SiteHeader } from '../../../components/layout/site-header';
import type * as Navigation from '../../../lib/navigation';

const location = vi.hoisted(() => ({ pathname: '/models/example' }));

vi.mock('../../../lib/navigation', async (original) => ({
  ...(await original<typeof Navigation>()),
  usePathname: () => location.pathname,
}));

test('published desktop and mobile navigation follows CMS order without a site publication', async () => {
  const menu = publishedNavigationFixture();
  menu.items = [menu.items[3], menu.items[1], menu.items[0]];
  menu.items[0].link = {
    kind: 'external',
    label: menu.items[0].link.label,
    url: 'https://docs.oneaster.ai/en',
  };
  menu.items[0].target = '_blank';
  menu.items.push({
    id: '30000000-0000-4000-8000-000000000009',
    link: {
      kind: 'external',
      label: 'Exact external URL',
      url: 'https://docs.oneaster.ai/en/api-reference',
    },
    target: '_blank',
  });
  render(
    <TestLocaleProvider>
      <SitePublicationProvider site={null} navigationMenus={{ 'site-header': menu }}>
        <SiteHeader authenticated consoleHref="/console" />
      </SitePublicationProvider>
    </TestLocaleProvider>,
  );
  const desktop = screen.getByRole('navigation');
  const links = within(desktop).getAllByRole('link');
  const destinations = [
    'https://docs.oneaster.ai/en',
    '/models',
    '/',
    'https://docs.oneaster.ai/en/api-reference',
  ];
  expect(links.map((link) => link.getAttribute('href'))).toEqual(destinations);
  expect(links[0]).toHaveAttribute('target', '_blank');
  expect(links[0]).toHaveAttribute('rel', 'noopener noreferrer');
  expect(links[1]).toHaveAttribute('aria-current', 'page');
  expect(links[2]).not.toHaveAttribute('aria-current');
  const toggle = screen.getByRole('button', { name: 'Open navigation', expanded: false });
  fireEvent.click(toggle);
  const mobile = within(screen.getByRole('dialog')).getByRole('navigation');
  expect(
    within(mobile)
      .getAllByRole('link')
      .slice(0, 4)
      .map((link) => link.getAttribute('href')),
  ).toEqual(destinations);
  const docs = within(mobile).getByRole('link', { name: menu.items[0].link.label });
  document.addEventListener('click', (event) => event.preventDefault(), { once: true });
  fireEvent.click(docs);
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await waitFor(() => expect(toggle).toHaveFocus());
});

test.each([null, { ...publishedNavigationFixture(), items: [] }])(
  'missing and explicitly empty published menus render no fallback links',
  (menu) => {
    render(
      <TestLocaleProvider>
        <SitePublicationProvider
          site={publishedSiteFixture()}
          navigationMenus={{ 'site-header': menu }}
        >
          <SiteHeader authenticated={false} consoleHref="/login?next=%2Fconsole" />
        </SitePublicationProvider>
      </TestLocaleProvider>,
    );
    expect(within(screen.getByRole('navigation')).queryAllByRole('link')).toEqual([]);
    expect(
      within(screen.getByRole('banner')).getByRole('link', { name: 'Console' }),
    ).toHaveAttribute('href', '/login?next=%2Fconsole');
    expect(
      within(screen.getByRole('banner')).getByRole('link', { name: 'Sign up' }),
    ).toBeInTheDocument();
  },
);

test.each([
  ['/', 'Home'],
  ['/models/item?mode=full#description', 'Model detail'],
  ['/models/item/versions', 'Model detail'],
  ['/models/itemized', 'Models'],
  ['/models-other', null],
  ['/create', 'Create'],
  ['/docs', null],
])('pathname %s selects only the first longest complete segment match', (pathname, label) => {
  if (typeof pathname !== 'string') throw new Error('Expected pathname');
  location.pathname = pathname;
  const menu = publishedNavigationFixture();
  menu.items.push(
    {
      id: '30000000-0000-4000-8000-000000000005',
      link: {
        kind: 'internal',
        label: 'Model detail',
        path: '/models/item/?preview=1',
        anchor: 'description',
      },
      target: '_self',
    },
    {
      id: '30000000-0000-4000-8000-000000000006',
      link: { kind: 'internal', label: 'Duplicate detail', path: '/models/item' },
      target: '_self',
    },
    {
      id: '30000000-0000-4000-8000-000000000007',
      link: { kind: 'internal', label: 'Create', path: '/create' },
      target: '_self',
    },
    {
      id: '30000000-0000-4000-8000-000000000008',
      link: { kind: 'external', label: 'External', url: 'https://example.test/models' },
      target: '_self',
    },
    {
      id: '30000000-0000-4000-8000-000000000009',
      link: { kind: 'action', label: 'Console action', action: 'console' },
      target: '_self',
    },
  );
  render(
    <TestLocaleProvider>
      <SitePublicationProvider site={null} navigationMenus={{ 'site-header': menu }}>
        <SiteHeader authenticated consoleHref="/console" />
      </SitePublicationProvider>
    </TestLocaleProvider>,
  );
  const current = screen.getByRole('navigation').querySelectorAll('[aria-current="page"]');
  expect([...current].map((link) => link.textContent)).toEqual(label ? [label] : []);
});
