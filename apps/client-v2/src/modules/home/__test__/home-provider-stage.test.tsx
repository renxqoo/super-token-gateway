import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { HomeTestProvider } from './home-test-provider';
import { HomeUiProvider } from '../home-ui-provider';
import { HomeProviderStage } from '../home-provider-stage';
import { resolveStageSlot } from '../home-provider-stage-model';
import type { HomeCatalogModel } from '../home-catalog-contract';

function providerModel(developer: string, index: number): HomeCatalogModel {
  return {
    id: String(index),
    developerId: developer,
    slug: `${developer.toLowerCase()}-model-${index}`,
    name: `${developer} Model ${index}`,
    developer,
    developerLogo: null,
    summary: 'Published model',
    medium: 'text',
    href: `/en/models/${developer.toLowerCase()}-model-${index}`,
    tasks: ['chat'],
    preview: null,
    price: null,
    priceUnavailable: false,
    modelId: developer,
    modelKind: 'text',
  };
}

test('resolveStageSlot assigns symmetric active, peek, off-stage, and hidden slots for six providers', () => {
  expect([0, 1, 2, 3, 4, 5].map((i) => resolveStageSlot(i, 0, 6))).toEqual([
    'active',
    'next',
    'far-next',
    'hidden',
    'far-prev',
    'prev',
  ]);
  expect([0, 1, 2, 3, 4, 5].map((i) => resolveStageSlot(i, 1, 6))).toEqual([
    'prev',
    'active',
    'next',
    'far-next',
    'hidden',
    'far-prev',
  ]);
});

test('switching providers via controls and peeking cards updates deck slots continuously', () => {
  const providers = ['Anthropic', 'OpenAI', 'ByteDance', 'Google', 'Alibaba', 'xAI'];
  const models = providers.map((dev, idx) => providerModel(dev, idx));
  const { container } = render(
    <HomeTestProvider>
      <HomeUiProvider>
        <HomeProviderStage {...stage(models)} />
      </HomeUiProvider>
    </HomeTestProvider>,
  );

  const activeHeadline = () => container.querySelector('[data-slot="active"] h3')?.textContent;

  expect(activeHeadline()).toBe('Anthropic Model 0');
  expect(container.querySelectorAll('[data-slot="prev"]')).toHaveLength(1);
  expect(container.querySelectorAll('[data-slot="next"]')).toHaveLength(1);

  const nextPeek = container.querySelector('[data-slot="next"] button[aria-label^="Show "]');
  expect(nextPeek).not.toBeNull();
  if (nextPeek) fireEvent.click(nextPeek);
  expect(activeHeadline()).not.toBe('Anthropic Model 0');

  const prevPeek = container.querySelector('[data-slot="prev"] button[aria-label^="Show "]');
  expect(prevPeek).not.toBeNull();
  if (prevPeek) fireEvent.click(prevPeek);
  expect(activeHeadline()).toBe('Anthropic Model 0');

  fireEvent.click(screen.getByRole('button', { name: 'ByteDance' }));
  expect(activeHeadline()).toBe('ByteDance Model 2');
});

test('provider artwork stays decorative and a missing summary does not invent model capabilities', () => {
  const item = {
    ...providerModel('OpenAI', 1),
    summary: '',
    preview: { url: '/model-preview.png', alt: 'Published model example' },
  };
  const { container } = render(
    <HomeTestProvider>
      <HomeUiProvider>
        <HomeProviderStage {...stage([item])} />
      </HomeUiProvider>
    </HomeTestProvider>,
  );
  expect(screen.getByRole('heading', { name: item.name })).toBeVisible();
  expect(screen.queryByText(/Flagship multimodal/)).not.toBeInTheDocument();
  expect(container.querySelector('img[src="/model-preview.png"]')).toBeNull();
  expect(screen.queryByRole('img')).not.toBeInTheDocument();
});

function stage(models: HomeCatalogModel[]) {
  return {
    groups: models.map((model) => ({
      id: model.developer,
      provider: model.developer,
      summary: null,
      models: [model],
    })),
    providers: {
      title: 'Providers',
      groups: models.map((model) => ({ developer: model.developer, models: [model.id] })),
    },
  };
}
