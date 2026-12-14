import { screen, within } from '@testing-library/react';
import { expect, test } from 'vitest';
import { PublishedModelFooter } from '../published-model-footer';
import { renderRuntime } from './runtime-test-fixture';

test('an unpublished footer directory offers the catalog without invented categories', () => {
  renderRuntime(<PublishedModelFooter groups={null} />);
  expect(screen.getByRole('link', { name: 'Models' })).toHaveAttribute('href', '/models');
  expect(screen.getAllByRole('link')).toHaveLength(1);
});

test('every published model is visible in its category without opening a disclosure', () => {
  const models = Array.from({ length: 12 }, (_, index) => ({
    slug: `image-${index}`,
    name: `Image model ${index}`,
  }));
  renderRuntime(<PublishedModelFooter groups={[{ label: 'Image', category: 'image', models }]} />);
  const directory = within(screen.getByRole('navigation', { name: 'Models' }));
  expect(directory.getByRole('link', { name: 'Image' })).toHaveAttribute(
    'href',
    '/models?category=image',
  );
  const links = directory.getAllByRole('link', { name: /^Image model / });
  expect(links).toHaveLength(12);
  for (const [index, link] of links.entries()) {
    expect(link).toBeVisible();
    expect(link).toHaveAccessibleName(`Image model ${index}`);
    expect(link).toHaveAttribute('href', `/models/image-${index}`);
  }
});
