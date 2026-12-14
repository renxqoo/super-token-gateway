import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, test } from 'vitest';
import { HomeTestProvider } from './home-test-provider';
import { HomeUiProvider } from '../home-ui-provider';
import { SitePublicationProvider } from '../../site';
import { publishedSiteFixture } from '../../site/testing';
import { publishedHomeFixture } from '../testing';
import { HomeWalkthrough } from '../home-walkthrough';
import { HomeNews } from '../home-news';

test('the API guide does not show the site footer disclaimer or simulated account data', () => {
  const { walkthrough } = publishedHomeFixture();
  const site = publishedSiteFixture();
  render(
    <HomeTestProvider>
      <SitePublicationProvider
        site={{ ...site, footer: { ...site.footer, disclaimer: 'Footer text only' } }}
        navigationMenus={{ 'site-header': null }}
      >
        <HomeUiProvider>
          <HomeWalkthrough {...walkthrough} />
        </HomeUiProvider>
      </SitePublicationProvider>
    </HomeTestProvider>,
  );
  expect(screen.getByRole('heading', { name: walkthrough.title })).toBeVisible();
  expect(screen.queryByText('Footer text only')).not.toBeInTheDocument();
  expect(screen.queryByText('New inference key ready')).not.toBeInTheDocument();
});

test('each published walkthrough tab opens its own caption and screenshot', async () => {
  const { walkthrough } = publishedHomeFixture();
  render(
    <HomeTestProvider>
      <HomeUiProvider>
        <HomeWalkthrough apiBaseUrl="https://edge.example/v1" {...walkthrough} />
      </HomeUiProvider>
    </HomeTestProvider>,
  );
  const tabs = screen.getAllByRole('tab');
  expect(tabs).toHaveLength(5);
  for (const [index, step] of walkthrough.steps.entries()) {
    fireEvent.click(tabs[index]);
    const panel = await screen.findByRole('tabpanel');
    expect(within(panel).getByRole('button', { name: step.alt })).toBeVisible();
    expect(panel.querySelector('img')).toHaveAttribute('src', step.screenshot.url);
    if (step.action === 'setBaseUrl') {
      expect(within(panel).getByText('https://edge.example/v1')).toBeVisible();
      expect(within(panel).getByRole('button', { name: 'Copy' })).toBeVisible();
    } else expect(within(panel).queryByText('https://edge.example/v1')).not.toBeInTheDocument();
  }
});
test('homepage news section renders published CMS articles and omits empty lists without fabrication', () => {
  const { container, rerender } = render(
    <HomeTestProvider>
      <HomeNews news={publishedHomeFixture().news} posts={[]} locale="en" />
    </HomeTestProvider>,
  );
  expect(container).toBeEmptyDOMElement();

  rerender(
    <HomeTestProvider>
      <HomeNews
        news={{
          ...publishedHomeFixture().news,
          moreLink: { kind: 'internal', path: '/blog', label: 'Read all articles' },
        }}
        locale="en"
        posts={[
          {
            id: 'post-1',
            slug: 'happywan',
            title: 'HappyWan Video Release',
            summary: 'Longer reference-guided video clips.',
            tag: 'Release',
            publishedAt: '2026-12-10T06:31:11.027Z',
            coverUrl: null,
            coverAlt: 'HappyWan',
            href: '/blog/happywan',
          },
        ]}
      />
    </HomeTestProvider>,
  );
  expect(screen.getByRole('heading', { name: 'Follow the latest news' })).toBeVisible();
  expect(screen.getByRole('link', { name: 'HappyWan Video Release' })).toHaveAttribute(
    'href',
    '/blog/happywan',
  );
  expect(screen.getByRole('link', { name: 'Read all articles →' })).toHaveAttribute(
    'href',
    '/blog',
  );
});
