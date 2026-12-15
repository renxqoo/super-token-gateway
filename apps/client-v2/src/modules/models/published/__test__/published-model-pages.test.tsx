import { beforeEach, expect, test, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import type { AnchorHTMLAttributes } from 'react';
import type { AbstractIntlMessages } from 'next-intl';
import {
  publishedModelFixture,
  publishedParameterReferenceFixture,
  publishedViewPageFixture,
} from '../../testing/published-model';

import { parsePublishedModel } from '../../service/cms/parse-published-model.server';
import { PublishedModelDetail } from '../published-model-detail';
import { PublishedModelList } from '../published-model-list';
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
beforeEach(() => window.history.replaceState({}, '', '/models/demo-orion-text-v1'));

function publishedList(props: Parameters<typeof PublishedModelList>[0]) {
  return <PublishedModelList {...props} />;
}
import { publishedModelMetadata } from '../published-model-metadata';
import { noCatalog, renderRuntime as render, runtimeFacets } from './runtime-test-fixture';

vi.mock('next-intl/server', async () => {
  const { createTranslator } = await import('next-intl');
  const { runtimeMessages } = await import('./runtime-test-fixture');
  const messages: AbstractIntlMessages = runtimeMessages;
  return {
    getTranslations: ({ namespace }: { namespace: string }) =>
      createTranslator({ locale: 'en', messages, namespace }),
  };
});
vi.mock('../../../../lib/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/models/demo-orion-text-v1',
  Link: ({
    locale,
    href,
    ...props
  }: AnchorHTMLAttributes<HTMLAnchorElement> & { locale: string; href: string }) => (
    <a {...props} href={`/${locale}${href}`} />
  ),
}));

test('benchmarks display formatted results and a linked source before independent features', async () => {
  const source = publishedModelFixture();
  source.content = {
    ...Object(source.content),
    benchmarks: {
      version: 1,
      children: [
        {
          type: 'paragraph',
          children: [
            { type: 'text', text: 'Median latency: 124 ms', format: ['bold'] },
            {
              type: 'link',
              url: 'https://example.org/report',
              children: [{ type: 'text', text: 'Lab report' }],
            },
          ],
        },
      ],
    },
    highlights: [{ title: 'Streaming', description: 'Receive partial results', sourceId: 'lab' }],
  };
  const model = parsePublishedModel(source, { locale: 'en', slug: 'demo-orion-text-v1' });
  render(
    await PublishedModelDetail({ model, locale: 'en', formattingLocale: 'en', catalog: noCatalog }),
  );
  const report = screen.getByRole('heading', { name: 'Benchmark' }).closest('section');
  if (!report) throw new Error('Missing report');
  expect(within(report).getByText('Median latency: 124 ms').closest('strong')).toBeVisible();
  expect(within(report).getByRole('link', { name: 'Lab report' })).toHaveAttribute(
    'href',
    'https://example.org/report',
  );
  const feature = screen.getByRole('heading', { name: 'Streaming' });
  expect(report.contains(feature)).toBe(false);
  expect(report.compareDocumentPosition(feature) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('published detail shows structured use cases while retaining FAQ, facts, sources and API examples', async () => {
  const source = publishedModelFixture();
  source.content = {
    ...Object(source.content),
    strengths: richText('A published strength.'),
    limitations: richText('A published limitation.'),
    selectionAdvice: richText('A published selection note.'),
    useCases: [
      {
        title: 'A published use case.',
        audience: 'Creators',
        task: 'Testing',
        input: 'Prompt',
        result: 'Text',
      },
    ],
  };
  const model = parsePublishedModel(source, { locale: 'en', slug: 'demo-orion-text-v1' });
  render(
    await PublishedModelDetail({ formattingLocale: 'en', model, locale: 'en', catalog: noCatalog }),
  );
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Local Demo Orion');
  expect(screen.getAllByText('local-demo/demo-orion-text-v1')[0]).toBeVisible();
  expect(
    screen.getByText('Verifies independent translation publishing and server rendering.'),
  ).toBeVisible();
  expect(screen.getByText('A published strength.')).toBeVisible();
  expect(screen.getByText('A published selection note.')).toBeVisible();
  expect(screen.getByText('A published limitation.')).toBeVisible();
  expect(screen.getByText('A published use case.')).toBeVisible();
  fireEvent.click(screen.getByRole('link', { name: 'Pricing' }));
  expect(screen.getAllByText('32,000 tokens')[0]).toBeVisible();
  expect(screen.getAllByText('4,096 tokens')[0]).toBeVisible();
  expect(screen.getByText('Is this a real model?')).toBeVisible();
  const question = screen.getByText('Is this a real model?', { selector: 'summary' });
  const answer = screen.getByText('This is a fixture in an isolated local database.');
  expect(answer).toBeVisible();
  fireEvent.click(question);
  expect(answer).not.toBeVisible();
  fireEvent.click(question);
  expect(answer).toBeVisible();
  expect(
    screen.getByText('Local integration fixture, not a real model specification'),
  ).toBeVisible();
  expect(
    screen.queryByRole('link', {
      name: 'Local integration fixture, not a real model specification',
    }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getAllByRole('link', { name: 'API access' })[0]);
  expect(screen.getByText('Hello', { selector: 'code' }).textContent).toBe('  Hello\n');
  expect(screen.getByRole('link', { name: 'Back to model catalog' })).toHaveAttribute(
    'href',
    '/models',
  );
});

test('cn release dates use the published formatting locale while catalog links retain cn', async () => {
  const model = parsePublishedModel(publishedModelFixture(), {
    locale: 'en',
    slug: 'demo-orion-text-v1',
  });
  model.releaseDate = '2026-01-02';
  render(
    await PublishedModelDetail({
      model,
      locale: 'cn',
      formattingLocale: 'zh-CN',
      catalog: noCatalog,
    }),
  );
  expect(screen.getByText('2026年1月2日', { selector: 'time' })).toHaveAttribute(
    'dateTime',
    '2026-01-02',
  );
  expect(screen.getByRole('link', { name: 'Back to model catalog' })).toHaveAttribute(
    'href',
    '/cn/models',
  );
});

test('published cards link the real slug and pagination retains active server controls', () => {
  const model = parsePublishedModel(publishedModelFixture(), {
    locale: 'en',
    slug: 'demo-orion-text-v1',
  });
  render(
    publishedList({
      locale: 'en',
      facets: runtimeFacets,
      previews: {},
      pricing: { status: 'available', models: [] },
      publication: publishedViewPageFixture([model], { page: 2, limit: 1, totalDocs: 3 }),
      query: { page: 2, limit: 1, task: 'coding' },
    }),
  );
  expect(screen.getByRole('link', { name: 'View Local Demo Orion details' })).toHaveAttribute(
    'href',
    '/models/demo-orion-text-v1?catalog=%2Fmodels%3Fpage%3D2%26limit%3D1%26task%3Dcoding',
  );
  expect(screen.getByRole('button', { name: 'Load more' })).toBeVisible();
  expect(screen.queryByText('USD / 1M tokens')).not.toBeInTheDocument();
});

test('published catalog empty state is explicit without fabricating demo cards', () => {
  render(
    publishedList({
      locale: 'en',
      publication: publishedViewPageFixture([]),
      query: {},
      facets: runtimeFacets,
      previews: {},
      pricing: { status: 'available', models: [] },
    }),
  );
  expect(screen.getByText('No models match these filters.')).toBeVisible();
  expect(
    within(screen.getByRole('list', { name: 'Models' })).queryByRole('link'),
  ).not.toBeInTheDocument();
});

test('published metadata uses the exact revision SEO and only actual indexable translation paths', () => {
  const model = parsePublishedModel(publishedModelFixture(), {
    locale: 'en',
    slug: 'demo-orion-text-v1',
  });
  const metadata = publishedModelMetadata(model, 'en', {
    languages: [
      { code: 'en', htmlLang: 'en' },
      { code: 'zh', htmlLang: 'zh' },
    ],
    origin: 'https://oneaster.example',
  });
  expect(metadata.title).toEqual({ absolute: 'Local Demo Orion | OneAster' });
  expect(metadata.description).toBe(
    'A local integration fixture, not a real model specification or benchmark.',
  );
  expect(metadata.alternates).toEqual({
    canonical: 'https://oneaster.example/models/demo-orion-text-v1',
    languages: {
      en: 'https://oneaster.example/models/demo-orion-text-v1',
      'x-default': 'https://oneaster.example/models/demo-orion-text-v1',
      zh: 'https://oneaster.example/zh/models/demo-orion-text-v1',
    },
  });
  model.seo.allowIndex = false;
  const zh = model.translations.find((entry) => entry.locale === 'zh');
  if (!zh) throw new Error('Fixture requires the published Chinese relation');
  zh.allowIndex = false;
  const hidden = publishedModelMetadata(model, 'en', {
    languages: [
      { code: 'en', htmlLang: 'en' },
      { code: 'zh', htmlLang: 'zh' },
    ],
    origin: 'https://oneaster.example',
  });
  expect(hidden.robots).toEqual({ index: false, follow: true });
  expect(hidden.alternates?.languages).not.toHaveProperty('zh');
  expect(
    publishedModelMetadata(model, 'en', {
      languages: [
        { code: 'en', htmlLang: 'en' },
        { code: 'zh', htmlLang: 'zh' },
      ],
      origin: null,
    }),
  ).not.toHaveProperty('alternates');
});

function richText(content: string) {
  return {
    version: 1,
    children: [{ type: 'paragraph', children: [{ type: 'text', text: content }] }],
  };
}

test('model details without a trial or examples keep a working integration link', async () => {
  const model = parsePublishedModel(publishedModelFixture(), {
    locale: 'en',
    slug: 'demo-orion-text-v1',
  });
  const { container } = render(
    await PublishedModelDetail({
      model: { ...model, requestExamples: [] },
      formattingLocale: 'en',
      locale: 'en',
      catalog: noCatalog,
      comparisons: [{ ...model, id: 'second', slug: 'other' }],
      comparisonDimensions: ['tasks'],
    }),
  );
  expect(container.querySelector('#compare')).toBeInTheDocument();
  expect(container.querySelector('a[href="#studio"]')).toBeNull();
  expect(container.querySelector('a[href="#integration"]')).toBeVisible();
  expect(container.querySelector('#integration')).toHaveTextContent(
    'How to Integrate the Local Demo Orion API',
  );
});

test('a missing Core rate keeps a single pricing target in the hero and no empty section link', async () => {
  const model = parsePublishedModel(publishedModelFixture(), {
    locale: 'en',
    slug: 'demo-orion-text-v1',
  });
  render(
    await PublishedModelDetail({ formattingLocale: 'en', model, locale: 'en', catalog: noCatalog }),
  );
  const pricing = screen.getByRole('link', { name: 'Pricing' });
  expect(pricing).toHaveAttribute('href', '#pricing');
  expect(pricing.closest('[data-model-workspace]')).toBeNull();
  expect(document.querySelectorAll('#pricing')).toHaveLength(1);
  expect(screen.queryByRole('table', { name: 'Pricing' })).not.toBeInTheDocument();
  expect(
    screen.getByRole('navigation', { name: 'Model details' }).querySelector('a[href="#overview"]'),
  ).toBeVisible();
});

test('an unpublished parameter reference never turns the context window into an API input limit', async () => {
  const model = parsePublishedModel(publishedModelFixture(), {
    locale: 'en',
    slug: 'demo-orion-text-v1',
  });
  render(
    await PublishedModelDetail({ formattingLocale: 'en', model, locale: 'en', catalog: noCatalog }),
  );
  const overview = within(screen.getByRole('region', { name: 'About this model' }));
  expect(overview.getByText('32,000 tokens')).toBeVisible();
  expect(overview.queryByText(/input tokens/i)).not.toBeInTheDocument();
  expect(overview.queryByText('context_window')).not.toBeInTheDocument();
  expect(overview.queryByText('max_tokens')).not.toBeInTheDocument();
  expect(overview.getByText(/tool use/i)).toBeVisible();
});

test('model metadata belongs to the overview and missing context limits stay absent', async () => {
  const model = parsePublishedModel(publishedModelFixture(), {
    locale: 'en',
    slug: 'demo-orion-text-v1',
  });
  render(
    await PublishedModelDetail({
      formattingLocale: 'en',
      model: {
        ...model,
        specifications: {
          ...model.specifications,
          contextWindowTokens: null,
          maxOutputTokens: null,
          parameterCountBillions: 70,
          licenseName: 'Apache 2.0',
        },
      },
      locale: 'en',
      catalog: noCatalog,
    }),
  );
  const overview = within(screen.getByRole('region', { name: 'About this model' }));
  expect(overview.getByText(/70B/)).toBeVisible();
  expect(overview.getByText('Apache 2.0')).toBeVisible();
  expect(overview.queryByText('Context window')).not.toBeInTheDocument();
  expect(overview.queryByText('Maximum output')).not.toBeInTheDocument();
});

test('media limits published in CMS stay visible without a matching Core catalog', async () => {
  const model = parsePublishedModel(publishedModelFixture(), {
    locale: 'en',
    slug: 'demo-orion-text-v1',
  });
  render(
    await PublishedModelDetail({
      formattingLocale: 'en',
      model: {
        ...model,
        modelKind: 'image',
        specifications: {
          ...model.specifications,
          imageMaxResolution: '8K (upscaled)',
          maxImagesPerRequest: 4,
        },
      },
      locale: 'en',
      catalog: noCatalog,
    }),
  );
  const overview = within(screen.getByRole('region', { name: 'About this model' }));
  expect(overview.getByText('8K (upscaled)')).toBeVisible();
  expect(overview.getByText('Max images per request').nextElementSibling).toHaveTextContent(/^4$/);
});

test('published input parameters preserve field names, labels, types and required flags', async () => {
  const model = parsePublishedModel(
    { ...publishedModelFixture(), parameterReference: publishedParameterReferenceFixture() },
    { locale: 'en', slug: 'demo-orion-text-v1' },
  );
  render(
    await PublishedModelDetail({ formattingLocale: 'en', model, locale: 'en', catalog: noCatalog }),
  );
  const overview = within(screen.getByRole('region', { name: 'About this model' }));
  const inputs = within(overview.getByRole('table', { name: 'Local Demo Orion API Parameters' }));
  const prompt = inputs.getByRole('row', { name: /prompt.*Required.*textarea.*Prompt/ });
  expect(prompt).toBeVisible();
  expect(inputs.getByRole('row', { name: /count.*number.*Count/ })).not.toHaveTextContent(
    'Required',
  );
});
