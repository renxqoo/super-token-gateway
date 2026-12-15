import { screen, within } from '@testing-library/react';
import { expect, test } from 'vitest';
import { ModelPricingPanel } from '../../pricing/model-pricing-panel';
import { parsePublishedModel } from '../../service/cms/parse-published-model.server';
import { parseModelCatalogDetail } from '../../service/core/read-model-catalog.server';
import { publishedModelFixture } from '../../testing';
import { videoSecondDisplay } from '../../testing/video-quote';
import { renderRuntime } from './runtime-test-fixture';
import { PublishedModelPriceSummary } from '../published-model-price-summary';

function videoPricingProps(display: unknown, officialPrice?: unknown) {
  const parsed = parsePublishedModel(publishedModelFixture(), {
    locale: 'en',
    slug: 'demo-orion-text-v1',
  });
  const catalog = parseModelCatalogDetail({
    data: {
      model: {
        model_name: parsed.modelId,
        enable_groups: ['default'],
        supported_endpoint_types: ['openai-video'],
        pricing: { display },
        official_price: officialPrice,
      },
    },
  });
  return {
    model: { ...parsed, modelKind: 'video' },
    catalog: { status: 'available', detail: catalog },
    formattingLocale: 'en',
  } as const;
}

function renderVideoPricing(display: unknown, officialPrice?: unknown) {
  return renderRuntime(<ModelPricingPanel {...videoPricingProps(display, officialPrice)} />);
}

test('different fees remain named when each video specification has only one fee', () => {
  const display = videoSecondDisplay({ '480p': '0.05', '720p': '0.06' });
  renderVideoPricing({
    ...display,
    usage_fields: [
      { key: 'duration', unit: 'second', unit_quantity: '1', label: { en: 'Generate video' } },
      { key: 'extend', unit: 'second', unit_quantity: '1', label: { en: 'Extend video' } },
    ],
    rows: [display.rows[0], { ...display.rows[1], prices: { extend: '0.06' } }],
  });
  const table = within(screen.getByRole('table'));
  expect(
    within(table.getByRole('row', { name: /480p/ })).getByText('Generate video'),
  ).toBeVisible();
  expect(within(table.getByRole('row', { name: /720p/ })).getByText('Extend video')).toBeVisible();
});

test('a reference-only video labels the reference fee and leaves its market comparison empty', () => {
  const display = videoSecondDisplay({ '480p': '0.02' });
  renderVideoPricing(
    {
      ...display,
      usage_fields: [{ key: 'input_duration', unit: 'second', unit_quantity: '1' }],
      rows: [{ ...display.rows[0], prices: { input_duration: '0.02' } }],
    },
    { currency: 'USD', unit: 'per_second', rates: { price: '0.06' } },
  );
  const table = within(screen.getByRole('table'));
  const reference = within(table.getByRole('row', { name: /480p.*Reference video/ }));
  expect(reference.getByTitle('2 credits / seconds')).toBeVisible();
  expect(reference.getAllByRole('cell')).toHaveLength(1);
  expect(screen.queryByText('6 credits / seconds')).not.toBeInTheDocument();
});

test.each([
  ['0.0000003', '0.00003', '99.9%'],
  ['0.0006', '0.06', '99.4%'],
] as const)(
  'regression: exact video output at %s USD keeps the official strikethrough in the summary and table',
  (usd, credits, discount) => {
    const display = videoSecondDisplay({ '480p': usd });
    const props = videoPricingProps(
      {
        ...display,
        condition_fields: [...display.condition_fields, { key: 'mode', values: ['standard'] }],
        rows: [{ ...display.rows[0], when: { resolution: '480p', mode: 'standard' } }],
      },
      { currency: 'USD', unit: 'per_second', rates: { price: '0.1' } },
    );
    const { container } = renderRuntime(
      <>
        <PublishedModelPriceSummary catalog={props.catalog} />
        <ModelPricingPanel {...props} />
      </>,
    );
    const table = within(screen.getByRole('table'));
    expect(table.getByText(credits)).toBeVisible();
    expect(table.getByText(discount)).toBeVisible();
    expect(table.getByText('10').closest('del')).toBeVisible();
    expect(screen.getByText(`−${discount}`)).toBeVisible();
    expect(container.querySelector('aside del')).toHaveTextContent('10');
  },
);
