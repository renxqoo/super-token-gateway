import { render, screen, within } from '@testing-library/react';
import { expect, test } from 'vitest';
import { HomeTestProvider } from './home-test-provider';
import { HomePage } from '../home-page';
import { parsePublishedHome } from '../server';
import sample from '../testing/home.generated';

const explore = {
  title: 'Explore more',
  items: ['/models', 'https://docs.example/guide', '/pricing', '/blog'].map((path, i) => ({
    id: `10000000-0000-4000-8000-00000000000${i}`,
    title: `Card ${i}`,
    description: `Details ${i}`,
    link: path.startsWith('/')
      ? { kind: 'internal', path, label: `Go ${i}` }
      : { kind: 'external', url: path, label: `Go ${i}` },
  })),
};
function page(data: unknown) {
  const home = parsePublishedHome({ ...sample, explore: data }, { locale: 'en' });
  return (
    <HomeTestProvider>
      <HomePage home={home} hero={<div />} />
    </HomeTestProvider>
  );
}
test('Explore more displays all four published destinations in order without news and honors hiding', () => {
  const { rerender } = render(page(explore));
  const section = within(screen.getByRole('region', { name: 'Explore more' }));
  expect(section.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
    '/models',
    'https://docs.example/guide',
    '/pricing',
    '/blog',
  ]);
  expect(section.getByText('Details 3')).toBeVisible();
  rerender(page({ ...explore, hidden: true }));
  expect(screen.queryByText('Explore more')).toBeNull();
});
test('Explore more rejects partial groups and unsafe published targets', () => {
  expect(() => page({ ...explore, items: explore.items.slice(1) })).toThrow('invalid-response');
  const unsafe = structuredClone(explore);
  unsafe.items[1].link.url = 'javascript:alert(1)';
  expect(() => page(unsafe)).toThrow('invalid-response');
});
