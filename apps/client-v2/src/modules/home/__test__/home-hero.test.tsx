import { model } from './home-catalog-model';
import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { HomeCatalog } from '../home-catalog';
import { HomeHero } from '../home-hero';
import { HomeTestProvider } from './home-test-provider';
import { HomeUiProvider } from '../home-ui-provider';
import { publishedHomeFixture } from '../testing';

test('a hero without published media does not load a local poster or video', () => {
  const { hero } = publishedHomeFixture();
  const { container } = render(
    <HomeTestProvider>
      <HomeUiProvider>
        <HomeHero hero={{ ...hero, background: undefined }} />
      </HomeUiProvider>
    </HomeTestProvider>,
  );
  expect(container.querySelector('img, video')).toBeNull();
});

test('a missing catalog total never advertises 50+ models or counts a partial showcase', () => {
  const entry = model();
  const home = publishedHomeFixture();
  render(
    <HomeTestProvider>
      <HomeUiProvider>
        <HomeHero
          hero={home.hero}
          dock={
            <HomeCatalog discovery={home.discovery} section={{ state: 'ready', models: [entry] }} />
          }
        />
      </HomeUiProvider>
    </HomeTestProvider>,
  );
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(home.hero.title);
  expect(screen.queryByText(/50\+/)).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: home.discovery.allModelsLink.label })).toHaveAttribute(
    'href',
    '/models',
  );
});
