import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { publishedModelViewFixture } from '../../testing';
import type { PublishedModelCard } from '../../published-model-contract';
import { CatalogProductCover } from '../catalog-product-cover';

const cover = {
  url: 'https://cms.example/mountains.webp',
  alt: 'Mountain background',
  width: 1280,
  height: 800,
};
const developerLogo = {
  url: 'https://cms.example/provider.webp',
  alt: 'Provider logo',
  width: 128,
  height: 128,
};
const modelLogo = { ...developerLogo, url: 'https://cms.example/model.webp', alt: 'Model logo' };

function showCover(patch: Partial<PublishedModelCard> = {}) {
  const model: PublishedModelCard = {
    ...publishedModelViewFixture(),
    category: { key: 'text', name: 'text', id: '00000000-0000-4000-8000-000000000517' },
    modelKind: 'text',
    cover,
    developerLogo,
    logo: modelLogo,
    ...patch,
  };
  return (
    <CatalogProductCover
      model={model}
      preview={model.cover ? { ...model.cover, mediaType: 'image' } : null}
      priority={false}
      price={null}
    />
  );
}

test('a failed catalog logo leaves its background and recovers on a new logo URL', () => {
  const { rerender } = render(showCover());
  fireEvent.error(screen.getByRole('img', { name: 'Provider logo' }));
  expect(screen.queryByRole('img', { name: 'Provider logo' })).toBeNull();
  expect(screen.getByRole('img', { name: 'Mountain background' })).toBeInTheDocument();
  rerender(
    showCover({
      developerLogo: { ...developerLogo, url: 'https://cms.example/new-provider.webp' },
    }),
  );
  expect(screen.getByRole('img', { name: 'Provider logo' })).toHaveAttribute(
    'src',
    'https://cms.example/new-provider.webp',
  );
});

test('a failed background uses one fallback logo and recovers when the cover changes', () => {
  const { rerender } = render(showCover());
  fireEvent.error(screen.getByRole('img', { name: 'Mountain background' }));
  expect(screen.queryByRole('img', { name: 'Mountain background' })).not.toBeInTheDocument();
  expect(screen.getByRole('img', { name: 'Model logo' })).toHaveAttribute('src', modelLogo.url);
  rerender(showCover({ cover: { ...cover, url: 'https://cms.example/new-mountains.webp' } }));
  expect(screen.getByRole('img', { name: 'Mountain background' })).toHaveAttribute(
    'src',
    'https://cms.example/new-mountains.webp',
  );
  expect(screen.getByRole('img', { name: 'Provider logo' })).toBeInTheDocument();
});
