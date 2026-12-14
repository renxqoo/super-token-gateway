import { ModelComparisonMatrix } from '../published-model-comparison';
import { modelPricingFixture } from '../../testing/pricing';
import { expect, test, vi } from 'vitest';
import type { AbstractIntlMessages } from 'next-intl';
import { fireEvent, screen, within } from '@testing-library/react';
import {
  publishedModelFixture,
  publishedParameterReferenceFixture,
} from '../../testing/published-model';
import { parsePublishedModel } from '../../service/cms/parse-published-model.server';
import { PublishedModelDetail } from '../published-model-detail';
import { renderPublishedModelNotices } from '../published-model-overview';
import { publishedModelMetadata } from '../published-model-metadata';
import { noCatalog, renderRuntime } from './runtime-test-fixture';

vi.mock('next-intl/server', async () => {
  const { createTranslator } = await import('next-intl');
  const { runtimeMessages } = await import('./runtime-test-fixture');
  const messages: AbstractIntlMessages = runtimeMessages;
  return {
    getTranslations: ({ namespace }: { namespace?: string }) =>
      createTranslator({ locale: 'en', messages, namespace }),
  };
});
vi.mock('../../service/cms/read-model-integrations.server', () => ({
  readModelIntegrations: vi.fn((slug: string) =>
    Promise.resolve({
      modelId: 'local-demo/demo-orion-text-v1',
      profileKey: 'core.chat',
      recipeKey: 'core.http',
      flowKey: 'chat.json',
      exampleId: '10000000-0000-4000-8000-000000000001',
      examples: [{ key: 'curl', language: 'cURL', code: '  Hello\n', requirements: [] }],
      agentInstructions: `Call ${slug}`,
      documentationUrl: '/en/docs',
    }),
  ),
}));
vi.mock('../../../../lib/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/models/demo-orion-text-v1',
  Link: 'a',
}));
const context = { locale: 'en', slug: 'demo-orion-text-v1' };
const props = { locale: 'en', formattingLocale: 'en', catalog: noCatalog };
test('the parameter reference shows the published description, accepted values, bounds and false or zero defaults', async () => {
  const source = publishedModelFixture();
  const ref = publishedParameterReferenceFixture();
  source.parameterReference = {
    ...ref,
    fields: [
      ...ref.fields,
      {
        name: 'strength',
        label: 'Strength',
        type: 'number',
        description: 'Controls variation.',
        required: false,
        min: 0,
        max: 1,
        step: 0.1,
        defaultValue: 0,
      },
      { name: 'stream', label: 'Stream', type: 'boolean', required: false, defaultValue: false },
      {
        name: 'mode',
        label: 'Mode',
        type: 'select',
        required: false,
        options: [{ label: 'Precise', value: 'exact' }],
      },
    ],
    scenarios: [
      {
        ...ref.scenarios[0],
        inputConstraints: [
          { field: 'count', max: 2 },
          { field: 'mode', required: false, allowedValues: [] },
        ],
      },
    ],
  };
  const model = parsePublishedModel(source, context);
  renderRuntime(await PublishedModelDetail({ ...props, model }));
  expect(screen.getByRole('link', { name: 'Input parameters' })).toHaveAttribute(
    'href',
    '#model-input-parameters',
  );
  const table = within(screen.getByRole('table', { name: 'Local Demo Orion API Parameters' }));
  expect(table.getByText('Controls variation.')).toBeVisible();
  expect(table.getByText('0')).toBeVisible();
  expect(table.getByText('false')).toBeVisible();
  expect(table.getByText('Step: 0.1')).toBeVisible();
  expect(table.getByText('Allowed range: 0–1')).toBeVisible();
  expect(table.getByText('exact')).toBeVisible();
  expect(table.getByText(/Maximum: 2/)).toBeVisible();
  expect(within(table.getByRole('row', { name: /Mode/ })).getByText('Not supported')).toBeVisible();
  expect(table.queryByText(/Allowed values.*\[\]/)).not.toBeInTheDocument();
});
test('model SEO and actions reach metadata, hero, integration and closing call to action', async () => {
  const source = publishedModelFixture();
  source.seo = {
    ...Object(source.seo),
    primaryKeywords: ['Orion API'],
    relatedKeywords: ['orion api', 'Pricing'],
  };
  source.content = {
    ...Object(source.content),
    documentationUrl: 'https://docs.example.org/orion',
    closingTitle: 'Start building',
    closingText: 'Make your first request.',
    primaryCta: { label: 'Open workspace', url: 'https://example.org/workspace' },
    secondaryCta: { label: 'API guide' },
  };
  const model = parsePublishedModel(source, context);
  expect(
    publishedModelMetadata(model, 'en', { origin: 'https://example.org', languages: [] }),
  ).toMatchObject({ keywords: ['Orion API', 'Pricing'] });
  renderRuntime(await PublishedModelDetail({ ...props, model }));
  expect(screen.getByRole('heading', { name: 'Start building' })).toBeVisible();
  const primary = screen.getAllByRole('link', { name: /Open workspace/ });
  expect(primary).toHaveLength(2);
  for (const link of primary) expect(link).toHaveAttribute('href', 'https://example.org/workspace');
  expect(screen.getAllByRole('link', { name: /API guide/ })).toHaveLength(2);
  expect(screen.getByRole('link', { name: /Read the documentation/ })).toHaveAttribute(
    'href',
    'https://docs.example.org/orion',
  );
});
test('custom-only comparison keeps values under the correct document after reordering', async () => {
  const source = publishedModelFixture();
  const other = '00000000-0000-4000-8000-000000000002';
  source.presentation = {
    sortOrder: 0,
    comparisonRows: [
      {
        label: 'Ideal for',
        currentValue: 'Posters',
        alternatives: [{ documentId: other, value: 'Logos' }],
      },
    ],
  };
  const model = parsePublishedModel(source, context);
  renderRuntime(
    await PublishedModelDetail({
      ...props,
      model,
      comparisons: [
        { ...model, id: '00000000-0000-4000-8000-000000000003', slug: 'other', name: 'Other' },
        { ...model, id: other, slug: 'design', name: 'Design' },
      ],
    }),
  );
  const row = screen.getByRole('row', { name: /Ideal for/ });
  expect(
    within(row)
      .getAllByRole('cell')
      .map((c) => c.textContent),
  ).toEqual(['Posters', '—', 'Logos']);
  expect(screen.getByRole('link', { name: 'Design' })).toHaveAttribute('href', '/models/design');
});

test('a linked use case opens its own example without starting a model call', async () => {
  const source = publishedModelFixture();
  source.content = {
    ...Object(source.content),
    useCases: [
      {
        title: 'Short greeting',
        audience: 'Writers',
        task: 'Draft a welcome',
        input: 'Hello',
        result: 'Greeting',
        showcaseId: '00000000-0000-4000-8000-000000000701',
      },
    ],
  };
  const model = parsePublishedModel(source, context);
  renderRuntime(await PublishedModelDetail({ ...props, model }));
  const useCase = screen.getByRole('heading', { name: 'Short greeting' }).closest('article');
  if (!useCase) throw new Error('Missing use case');
  const summary = within(useCase).getByText(/Example/, { selector: 'summary' });
  fireEvent.click(summary);
  expect(within(useCase).getByText('Hello!')).toBeVisible();
});

test('a configured trial label never invents a studio and a documentation link works without examples', async () => {
  const source = publishedModelFixture();
  const model = parsePublishedModel(
    {
      ...source,
      requestExamples: [],
      content: {
        primaryCta: { label: 'Try it now' },
        documentationUrl: 'https://docs.example.org/intro',
        closingTitle: 'More information',
      },
    },
    context,
  );
  const { container } = renderRuntime(await PublishedModelDetail({ ...props, model }));
  expect(container.querySelector('a[href="#studio"]')).toBeNull();
  expect(screen.queryByText('Try it now')).not.toBeInTheDocument();
  const links = screen.getAllByRole('link', { name: 'Read the documentation' });
  expect(links).toHaveLength(3);
  for (const link of links) expect(link).toHaveAttribute('href', 'https://docs.example.org/intro');
});

test('a standalone CMS integration guide remains readable without a request example', async () => {
  const model = parsePublishedModel(
    {
      ...publishedModelFixture(),
      requestExamples: [],
      integrationGuide: {
        version: 1,
        children: [
          {
            type: 'paragraph',
            children: [{ type: 'text', text: 'Read the model-specific instructions.' }],
          },
        ],
      },
    },
    context,
  );
  renderRuntime(await PublishedModelDetail({ ...props, model }));
  const guide = screen.getByText('Read the model-specific instructions.');
  expect(guide).toBeVisible();
  expect(screen.getByText('Send a Request and Get the Result')).toAppearBefore(guide);
  expect(screen.queryByText('cURL')).not.toBeInTheDocument();
});
test('blank selection advice leaves no empty panel below the comparison table', () => {
  const model = parsePublishedModel(
    {
      ...publishedModelFixture(),
      content: {
        selectionAdvice: {
          version: 1,
          children: [{ type: 'paragraph', children: [{ type: 'text', text: '  ' }] }],
        },
      },
    },
    context,
  );
  renderRuntime(
    <ModelComparisonMatrix
      model={model}
      comparisons={[{ ...model, id: 'other', name: 'Other' }]}
      dimensions={['inputs']}
      locale="en"
    />,
  );
  const comparison = screen.getByRole('region', { name: 'Compare' });
  expect(within(comparison).getByRole('table')).toBeVisible();
  expect(comparison.nextElementSibling).toBeNull();
});

test('empty limitations hide Things to consider while keeping published sources', async () => {
  const source = publishedModelFixture();
  source.content = {
    ...Object(source.content),
    limitations: { version: 1, children: [{ type: 'paragraph', children: [] }] },
  };
  const model = parsePublishedModel(source, context);
  renderRuntime(await renderPublishedModelNotices({ ...props, model }));
  expect(screen.getByRole('heading', { name: 'Model information sources' })).toBeVisible();
  expect(screen.queryByRole('heading', { name: 'Things to consider' })).not.toBeInTheDocument();
});

test('empty limitations without sources leave no notice spacing', async () => {
  const model = parsePublishedModel(
    { ...publishedModelFixture(), content: { limitations: { version: 1, children: [] } } },
    context,
  );
  const { container } = renderRuntime(await renderPublishedModelNotices({ ...props, model }));
  expect(container).toBeEmptyDOMElement();
});

test('comparison pricing selects the exact Model ID and skips a mismatched Core model', () => {
  const model = parsePublishedModel(publishedModelFixture(), context);
  const other = {
    ...model,
    id: '10000000-0000-4000-8000-000000000008',
    name: 'Comparison',
    slug: 'comparison',
    modelId: 'provider/other',
  };
  const missing = {
    ...other,
    id: '10000000-0000-4000-8000-000000000009',
    name: 'Missing',
    slug: 'missing',
    modelId: 'other',
  };
  const price = modelPricingFixture({
    modelId: other.modelId,
    modelName: other.modelId,
    available: true,
    rows: [{ code: 'image', category: 'image', unit: 'image', priceMicro: '70000' }],
  });
  renderRuntime(
    <ModelComparisonMatrix
      model={model}
      comparisons={[other, missing]}
      dimensions={['price']}
      locale="en"
      comparisonPrices={[{ ...price, modelId: missing.modelId }, price]}
    />,
  );
  expect(screen.getAllByText('7')).toHaveLength(1);
});

test('renders a full guide without a published request and removes the duplicate pricing destination', async () => {
  const model = parsePublishedModel(
    { ...publishedModelFixture(), title: 'Orion API', requestExamples: [], integrationGuide: null },
    context,
  );
  const { container } = renderRuntime(await PublishedModelDetail({ ...props, model }));
  expect(container.querySelector('main a[href="/pricing"]')).toBeNull();
  expect(screen.getByRole('heading', { name: 'How to Integrate the Orion API' })).toBeVisible();
  expect(screen.getByText('Prepare Your Inputs')).toBeVisible();
  expect(screen.queryByText('cURL')).toBeNull();
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Orion API');
});
test('source-free features and model benefits use the landing template and never render an empty citation', async () => {
  const model = parsePublishedModel(
    {
      ...publishedModelFixture(),
      title: 'Orion',
      content: {
        highlights: [{ title: 'Audio', description: 'Dictate an idea.' }],
        platformBenefits: [{ title: 'Unified billing', description: 'One invoice.' }],
        useCases: [
          {
            title: 'Drafts',
            audience: 'Authors',
            task: 'Outline',
            input: 'Notes',
            result: 'Draft',
          },
        ],
        faq: [{ question: 'How?', answer: 'Use a prompt.' }],
      },
    },
    context,
  );
  renderRuntime(await PublishedModelDetail({ ...props, model }));
  for (const name of [
    'See Orion in action',
    'Key Features',
    'Orion API Use Cases',
    'Why Use Orion API on OneAster?',
    'Frequently Asked Questions',
  ]) {
    expect(screen.getByRole('heading', { name })).toBeVisible();
  }
  expect(screen.getByRole('heading', { name: 'Unified billing' })).toBeVisible();
  expect(screen.getByText('One invoice.')).toBeVisible();
  expect(screen.getByText('Dictate an idea.').parentElement?.querySelector('small')).toBeNull();
});

test('the hero price link reaches the published pricing note when Core has no quote', async () => {
  const model = parsePublishedModel(publishedModelFixture(), context);
  const body = 'Billing depends on the submitted size.';
  const { container } = renderRuntime(
    await PublishedModelDetail({
      ...props,
      model: { ...model, pricingNotes: [{ body, sourceId: 'vendor' }] },
    }),
  );
  const targets = container.querySelectorAll<HTMLElement>('#pricing');
  expect(targets).toHaveLength(1);
  const section = within(targets.item(0));
  expect(section.getByRole('heading', { name: 'Local Demo Orion API Pricing' })).toBeVisible();
  expect(section.getByText('No public quote')).toBeVisible();
  expect(section.getByText(body)).toBeVisible();
  expect(screen.getAllByText(body)).toHaveLength(1);
});
