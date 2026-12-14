import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { TestLocaleProvider } from '../../../../i18n/testing/locale-provider';
import { modelPricingFixture } from '../../testing/model-pricing';
import { publishedModelViewFixture } from '../../testing';
import type { CoreModelPricing } from '../../public-model-pricing-contract';
import { CatalogDirectoryTable } from '../catalog-directory-table';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const baseModel = publishedModelViewFixture();

const callableModel = {
  ...baseModel,
  id: 'model-availableOnly',
  slug: 'orion-pro',
  name: 'Orion Pro',
  modelId: 'oneaster/orion-pro',
  developer: 'OneAster',
  summary: 'Fast reasoning text model',
  category: { ...baseModel.category, key: 'text' },
  modelKind: 'text' as const,
};

const unavailableModel = {
  ...baseModel,
  id: 'model-unavailable',
  slug: 'veo-preview',
  name: 'Veo Preview',
  modelId: 'google/veo-preview',
  developer: 'Google DeepMind',
  summary: 'Upcoming video generation preview',
  category: { ...baseModel.category, key: 'video', name: 'Video' },
  modelKind: 'video' as const,
  developerLogo: null,
};

const discountedPrice: CoreModelPricing = {
  ...modelPricingFixture({
    modelId: callableModel.modelId,
    trialKinds: ['text'],
    modelName: callableModel.modelId,
    available: true,
    priceVersion: 1,
    rows: [
      {
        category: 'input',
        code: 'input',
        unit: 'million_tokens',
        priceMicro: '1000000',
        standardPriceMicro: '2000000',
        discounted: true,
        discount: 0.5,
        durationPrices: [],
        resolution: null,
        durations: [],
        generateAudio: null,
      },
      {
        category: 'output',
        code: 'output',
        unit: 'million_tokens',
        priceMicro: '5000000',
        standardPriceMicro: '10000000',
        discounted: true,
        discount: 0.5,
        durationPrices: [],
        resolution: null,
        durations: [],
        generateAudio: null,
      },
    ],
  }),
  officialTokenPrice: {
    input: '2000000',
    output: '10000000',
  },
};

function renderTable(overrides: Partial<Parameters<typeof CatalogDirectoryTable>[0]> = {}) {
  return render(
    <TestLocaleProvider>
      <CatalogDirectoryTable
        models={[callableModel, unavailableModel]}
        prices={new Map([[callableModel.modelId, discountedPrice]])}
        unavailableModelIds={new Set([unavailableModel.modelId])}
        locale="en"
        query={{}}
        hash=""
        loading={false}
        totalCount={56}
        footer={<button type="button">Load more</button>}
        {...overrides}
      />
    </TestLocaleProvider>,
  );
}

test('table view renders the Core-supported Try action, unavailable icon link, discount details, and integrated footer', () => {
  renderTable();

  const rows = within(screen.getByRole('table')).getAllByRole('row');
  expect(rows).toHaveLength(3);

  const callableRow = within(rows[1]);
  expect(callableRow.getByRole('link', { name: 'Orion Pro' })).toHaveAttribute(
    'href',
    '/models/orion-pro',
  );
  expect(callableRow.getByText('Text', { exact: true })).toBeVisible();
  expect(callableRow.getByText('OneAster · Fast reasoning text model')).toBeVisible();
  expect(callableRow.getByText('50%', { exact: false })).toBeVisible();
  expect(callableRow.getByText('OFF', { exact: true })).toBeVisible();
  expect(callableRow.getByText('Callable', { exact: true })).toBeVisible();

  const tryLink = callableRow.getByRole('link', { name: 'View Orion Pro details' });
  expect(tryLink).toHaveTextContent('Try →');
  expect(tryLink).toHaveAttribute('target', '_blank');
  expect(tryLink).toHaveAttribute('rel', 'noopener noreferrer');

  const unavailableRow = within(rows[2]);
  expect(unavailableRow.getByText('Video', { exact: true })).toBeVisible();
  expect(unavailableRow.getByText('Unavailable', { exact: true })).toBeVisible();
  expect(unavailableRow.getAllByText('—')).toHaveLength(2);

  const arrowLink = unavailableRow.getByRole('link', { name: 'View Veo Preview details' });
  expect(arrowLink).toHaveTextContent('');
  expect(arrowLink).toHaveAttribute('target', '_blank');
  expect(arrowLink).toHaveAttribute('rel', 'noopener noreferrer');

  expect(screen.getByText('Showing 1–2 of 56 models')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Load more' })).toBeVisible();
});

test('table model ID chip copies the exact model ID and resets copied feedback after timeout', () => {
  vi.useFakeTimers();
  const writeText = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  });

  const { unmount } = renderTable({ models: [callableModel] });
  const copyButton = screen.getByRole('button', {
    name: 'Copy model ID: oneaster/orion-pro',
  });
  expect(copyButton).toHaveAttribute('title', 'Copy model ID: oneaster/orion-pro');

  fireEvent.click(copyButton);
  expect(writeText).toHaveBeenCalledWith('oneaster/orion-pro');
  expect(copyButton).toHaveAttribute('title', 'Copied');

  act(() => {
    vi.advanceTimersByTime(1200);
  });
  expect(copyButton).toHaveAttribute('title', 'Copy model ID: oneaster/orion-pro');

  fireEvent.click(copyButton);
  unmount();
  act(() => {
    vi.advanceTimersByTime(1200);
  });
});

test('an integrated model with a disabled Core entry keeps its price without a Try action', () => {
  renderTable({
    models: [callableModel],
    prices: new Map([[callableModel.modelId, { ...discountedPrice, available: false }]]),
  });
  const row = within(screen.getAllByRole('row')[1]);
  expect(row.getByText('Unavailable')).toBeVisible();
  expect(row.queryByText(/Try →/)).not.toBeInTheDocument();
  expect(row.queryByText('No public quote')).not.toBeInTheDocument();
  expect(row.getByText('50%', { exact: false })).toBeVisible();
});
