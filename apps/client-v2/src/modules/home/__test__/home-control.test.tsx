import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { publishedHomeFixture } from '../testing';
import { HomeAggregatorBento, HomeControl } from '../home-control';

test('selection guide uses only published benefits in order', () => {
  const home = publishedHomeFixture();
  render(<HomeControl home={home} />);
  expect(screen.getAllByRole('heading', { level: 3 }).map((item) => item.textContent)).toEqual(
    home.benefits.items.map((item) => item.title),
  );
  expect(screen.queryByText(/\$148.50/)).toBeNull();
});

test('short published advantage lists do not acquire made-up accounts or additional titles', () => {
  const { unifiedApi } = publishedHomeFixture();
  render(
    <HomeAggregatorBento
      section={{
        ...unifiedApi,
        title: 'For app builders',
        items: unifiedApi.items.slice(0, 1),
      }}
    />,
  );
  expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(1);
  expect(screen.getByText('For app builders')).toBeVisible();
  expect(screen.queryByText(/\$148.50/)).toBeNull();
});

test('moving an advantage keeps its uploaded illustration on the same card and omits missing media', () => {
  const home = publishedHomeFixture();
  const [first, second] = home.benefits.items;
  first.illustration = {
    url: 'https://media.example/art.png',
    width: 640,
    height: 360,
    mimeType: 'image/png',
    alt: 'Spending limit',
    decorative: false,
  };
  home.benefits.items = [second, first];
  render(<HomeControl home={home} />);
  const cards = screen.getAllByRole('article');
  expect(cards[0].querySelector('img')).toBeNull();
  expect(cards[1]).toContainElement(screen.getByRole('img', { name: 'Spending limit' }));
});
