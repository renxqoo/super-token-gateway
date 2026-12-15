import { screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { expect, test } from 'vitest';
import { PublishedModelPricing } from '../published-model-pricing';
import type { CoreModelQuote } from '../../model-runtime-contract';
import { renderRuntime, runtimeMessages } from './runtime-test-fixture';
const quote: CoreModelQuote = {
  id: 'core/exact',
  available: true,
  currency: 'CREDITS',
  microPerCredit: 10000,
  inputPricePerMillion: '1',
  outputPricePerMillion: '1',
  inputLimit: 16384,
  outputLimit: 4096,
  priceVersion: 3,
};

test('zero Core prices remain legitimate quotes and non-matching names never substitute for model IDs', () => {
  const view = renderRuntime(
    <PublishedModelPricing
      modelId="core/exact"
      quotes={{
        status: 'available',
        quotes: [{ ...quote, inputPricePerMillion: '0', outputPricePerMillion: '0' }],
      }}
    />,
  );
  expect(screen.getAllByText('0.0000 credits / 1M tokens')).toHaveLength(2);
  view.unmount();
  renderRuntime(
    <PublishedModelPricing
      modelId="CMS display name"
      quotes={{ status: 'available', quotes: [quote] }}
    />,
  );
  expect(
    screen.queryByText('No public Core quote is published for this model.'),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(screen.queryByText(/0\.0001 credits/)).not.toBeInTheDocument();
});

test('price transport failure is visibly different from a successful catalog without a matching quote', () => {
  const view = renderRuntime(
    <PublishedModelPricing
      modelId="core/exact"
      quotes={{ status: 'unavailable', reason: 'unavailable' }}
    />,
  );
  expect(screen.getByRole('status')).toBeVisible();
  expect(
    screen.queryByText('No public Core quote is published for this model.'),
  ).not.toBeInTheDocument();
  view.unmount();
  renderRuntime(
    <PublishedModelPricing
      modelId="core/exact"
      quotes={{ status: 'available', quotes: [{ ...quote, available: false }] }}
    />,
  );
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(screen.getAllByText('0.0001 credits / 1M tokens')).toHaveLength(2);
});

test('pending quotes keep a no-script link to the complete pricing directory', () => {
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={runtimeMessages} timeZone="UTC">
      <PublishedModelPricing modelId="core/exact" quotes={{ status: 'pending' }} />
    </NextIntlClientProvider>,
  );
  const document = new DOMParser().parseFromString(html, 'text/html');
  expect(document.querySelector('noscript a')).toHaveAttribute(
    'href',
    '/pricing?pricing=full#model-rates',
  );
});
