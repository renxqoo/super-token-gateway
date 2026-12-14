import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { TestLocaleProvider } from '../../../i18n/testing/locale-provider';
import { PublishedLink, SitePublicationProvider } from '../index';
import { publishedSiteFixture } from '../testing';

test.each(['/docs', '/docs/getting-started', '/docs?model=old#quickstart'])(
  'published documentation link %s goes directly to the external language home',
  (path) => {
    const site = publishedSiteFixture();
    site.header.docsUrl = 'https://guide.example/cn';
    render(
      <TestLocaleProvider initialLocale="zh">
        <SitePublicationProvider site={site} navigationMenus={{ 'site-header': null }}>
          <PublishedLink link={{ kind: 'internal', label: 'Read guide', path }} />
        </SitePublicationProvider>
      </TestLocaleProvider>,
    );
    expect(screen.getByRole('link', { name: 'Read guide' })).toHaveAttribute(
      'href',
      'https://guide.example/cn',
    );
  },
);

test.each([
  { target: '_blank', ctrlKey: false },
  { target: '_self', ctrlKey: true },
  { target: '_self', ctrlKey: false },
])(
  'internal $target link with ctrl=$ctrlKey closes navigation exactly once',
  ({ target, ctrlKey }) => {
    const onNavigate = vi.fn();
    render(
      <TestLocaleProvider>
        <PublishedLink
          link={{ kind: 'internal', label: 'Models', path: '/models' }}
          target={target}
          onNavigate={onNavigate}
        />
      </TestLocaleProvider>,
    );
    document.addEventListener('click', (event) => event.preventDefault(), { once: true });
    fireEvent.click(screen.getByRole('link', { name: 'Models' }), { ctrlKey });
    expect(onNavigate).toHaveBeenCalledTimes(1);
  },
);
