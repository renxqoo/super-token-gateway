import { HeroPriceEstimator } from '../hero-price-estimator';
import { ModelComparisonMatrix, ModelEditorialSections } from '../published-model-comparison';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { AnchorHTMLAttributes } from 'react';
import type { AbstractIntlMessages } from 'next-intl';
import { NextIntlClientProvider } from 'next-intl';
import { publishedModelFixture } from '../../testing/published-model';
import { parsePublishedModel } from '../../service/cms/parse-published-model.server';
import { parseModelCatalogDetail } from '../../service/core/read-model-catalog.server';
import { modelPricingFixture } from '../../testing/model-pricing';
import { videoSecondDisplay } from '../../testing/video-quote';
import { PublishedModelDetail } from '../published-model-detail';
import { buildHeroSpecChips, formatCompactNumber, formatTokenSlug } from '../published-model-specs';
import { PublishedModelPriceSummary } from '../published-model-price-summary';
import { runtimeMessages } from './runtime-test-fixture';

vi.mock('../../service/cms/read-model-integrations.server', () => ({
  readModelIntegrations: vi.fn((slug: string) =>
    Promise.resolve({
      modelId: 'local-demo/demo-orion-text-v1',
      profileKey: 'core.chat',
      recipeKey: 'core.http',
      flowKey: 'chat.json',
      exampleId: '10000000-0000-4000-8000-000000000001',
      examples: [
        {
          key: 'curl',
          language: 'cURL',
          code: 'curl https://api.oneaster.ai/v1',
          requirements: [],
        },
      ],
      agentInstructions: `Call ${slug}`,
      documentationUrl: '/en/docs',
    }),
  ),
}));

vi.mock('next-intl/server', async () => {
  const { createTranslator } = await import('next-intl');
  const { runtimeMessages: raw } = await import('./runtime-test-fixture');
  const messages: AbstractIntlMessages = raw;
  return {
    getTranslations: ({ namespace }: { namespace?: string }) =>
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
  }: AnchorHTMLAttributes<HTMLAnchorElement> & { locale?: string; href: string }) => (
    <a {...props} href={locale ? `/${locale}${href}` : href} />
  ),
}));

function renderUi(element: React.ReactElement) {
  return render(
    <NextIntlClientProvider locale="en" messages={runtimeMessages as AbstractIntlMessages}>
      {element}
    </NextIntlClientProvider>,
  );
}

test('a blank benchmark paragraph leaves no heading or gap in the model page', () => {
  const source = publishedModelFixture();
  source.content = {
    ...Object(source.content),
    benchmarks: {
      version: 1,
      children: [{ type: 'paragraph', children: [{ type: 'text', text: '   ' }] }],
    },
  };
  const model = parsePublishedModel(source, { locale: 'en', slug: 'demo-orion-text-v1' });
  renderUi(<ModelEditorialSections model={model} />);
  expect(screen.queryByRole('heading', { name: 'Benchmark' })).not.toBeInTheDocument();
});

test('formatCompactNumber and formatTokenSlug format raw CMS tokens and kebab slugs for display', () => {
  expect(formatCompactNumber(1_050_000)).toBe('1.05M');
  expect(formatCompactNumber(1_000_000)).toBe('1M');
  expect(formatCompactNumber(128_000)).toBe('128K');
  expect(formatCompactNumber(512)).toBe('512');
  expect(formatTokenSlug('image-generation')).toBe('Image Generation');
  expect(formatTokenSlug('speech-generation')).toBe('Speech Generation');
});

test('buildHeroSpecChips format specs concisely without duplicating prompt caching', () => {
  const model = parsePublishedModel(publishedModelFixture(), {
    locale: 'en',
    slug: 'demo-orion-text-v1',
  });
  model.specifications.contextWindowTokens = 1_050_000;
  model.specifications.maxOutputTokens = 128_000;
  model.capabilities = ['streaming', 'prompt-caching', 'tool-use'];
  const chips = buildHeroSpecChips(model);
  expect(chips).toContain('1.05M Context');
  expect(chips).toContain('128K Max Output');
  expect(chips).toContain('Text → Text');
  expect(chips).not.toContain('Prompt Caching');
});

test('detail uses explicit comparisons and a separate recommendation with its reason', async () => {
  const model = parsePublishedModel(publishedModelFixture(), {
    locale: 'en',
    slug: 'demo-orion-text-v1',
  });
  const siblingA = {
    ...model,
    id: '00000000-0000-4000-8000-000000000002',
    slug: 'demo-orion-pro',
    modelId: 'local-demo/demo-orion-pro',
    name: 'Local Demo Orion Pro',
  };
  const siblingB = {
    ...model,
    id: '00000000-0000-4000-8000-000000000003',
    slug: 'demo-orion-fast',
    modelId: 'local-demo/demo-orion-fast',
    name: 'Local Demo Orion Fast',
  };
  const { container } = renderUi(
    await PublishedModelDetail({
      model,
      locale: 'en',
      formattingLocale: 'en',
      comparisons: [siblingA, siblingB],
      comparisonDimensions: ['inputs'],
      related: [{ ...siblingB, reason: 'Lower latency' }],
      catalog: {
        status: 'available',
        detail: modelPricingFixture({
          modelName: model.modelId,
          kind: 'text',
          available: true,
          rows: [
            {
              discounted: false,
              category: 'input',
              discount: null,
              durationPrices: [],
              code: 'input',
              unit: 'million_tokens',
              priceMicro: '50000',
              resolution: null,
              durations: [],
              generateAudio: null,
            },
            {
              discounted: false,
              category: 'output',
              discount: null,
              durationPrices: [],
              code: 'output',
              unit: 'million_tokens',
              priceMicro: '250000',
              resolution: null,
              durations: [],
              generateAudio: null,
            },
          ],
          textQuote: null,
        }),
      },
    }),
  );

  const headings = [...container.querySelectorAll('h2')].map((h) => h.textContent?.trim());
  expect(headings).toContain('Local Demo Orion vs Alternatives: Which Should You Choose?');
  expect(screen.getByText('Lower latency')).toBeVisible();
  expect(headings).not.toContain('Why Use Local Demo Orion API on OneAster?');
  const compareEl = container.querySelector<HTMLElement>('#compare');
  if (!compareEl) throw new Error('Missing #compare section');
  const compare = within(compareEl);
  expect(compare.getByText('Local Demo Orion Pro')).toBeVisible();
  expect(compare.getByText('Local Demo Orion Fast')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Local Demo Orion Pro' })).toHaveAttribute(
    'href',
    '/models/demo-orion-pro',
  );
});

test('video hero pricing card lists secondary resolution tiers alongside the minimum rate without duplicating the minimum', async () => {
  const parsed = parsePublishedModel(publishedModelFixture(), {
    locale: 'en',
    slug: 'demo-orion-text-v1',
  });
  const model = { ...parsed, modelKind: 'video' as const, name: 'Seedance 2.5' };
  const entry = parseModelCatalogDetail({
    data: {
      model: {
        model_name: model.modelId,
        enable_groups: ['default'],
        supported_endpoint_types: ['openai-video'],
        pricing: {
          display: videoSecondDisplay({ '480p': '0.14', '720p': '0.315', '1080p': '0.79' }),
        },
      },
    },
  });
  renderUi(
    await PublishedModelDetail({
      model,
      locale: 'en',
      formattingLocale: 'en',
      catalog: { status: 'available', detail: entry },
    }),
  );
  const hero = within(screen.getByRole('complementary', { name: 'Price' }));
  expect(hero.getAllByText('14')).toHaveLength(1);
  expect(hero.getByText('720p')).toBeVisible();
  expect(hero.getByText('1080p')).toBeVisible();
});

test('evidence sections show published highlights and a verifiable source instead of inferred features', () => {
  const model = parsePublishedModel(publishedModelFixture(), {
    locale: 'en',
    slug: 'demo-orion-text-v1',
  });
  model.highlights = [
    {
      title: 'Verified example',
      description: 'Customer workflow',
      sourceId: model.sources.facts[0].id,
      showcaseId: null,
    },
  ];
  renderUi(<ModelEditorialSections model={model} />);
  expect(screen.getByText('Customer workflow')).toBeVisible();
  expect(screen.getByRole('link', { name: model.sources.facts[0].title })).toHaveAttribute(
    'href',
    model.sources.facts[0].url,
  );
});
test('regression: text hero pricing summary displays Cached Input column when cr cache rate is present', () => {
  const detail = modelPricingFixture({
    modelName: 'openai/gpt-6-luna',
    kind: 'text',
    available: true,
    rows: [
      {
        discounted: false,
        category: 'input',
        discount: null,
        durationPrices: [],
        code: 'input',
        unit: 'million_tokens',
        priceMicro: '50000',
        resolution: null,
        durations: [],
        generateAudio: null,
      },
      {
        discounted: false,
        category: 'output',
        discount: null,
        durationPrices: [],
        code: 'output',
        unit: 'million_tokens',
        priceMicro: '250000',
        resolution: null,
        durations: [],
        generateAudio: null,
      },
    ],
    textQuote: null,
  });
  detail.priceGroups = [
    {
      id: 'g1',
      conditions: [],
      durations: [],
      rates: [
        {
          key: 'cr',
          unit: 'token',
          unitQuantity: '1',
          priceCredits: '0.5',
          cache: true,
          label: { en: 'Cache read' },
        },
      ],
    },
  ];
  renderUi(<PublishedModelPriceSummary catalog={{ status: 'available', detail }} />);
  const hero = within(screen.getByRole('complementary', { name: 'Price' }));
  expect(hero.getByText('Cached Input')).toBeVisible();
  expect(hero.getByText('0.5')).toBeVisible();
});

test('short Q&A displays the estimate for 500 output tokens in full Credits after selection', () => {
  const detail = modelPricingFixture({
    modelName: 'priced',
    available: true,
    kind: 'text',
    textQuote: null,
    rows: [
      { code: 'input', unit: 'million_tokens', priceMicro: '1000000' },
      { code: 'output', unit: 'million_tokens', priceMicro: '2000000' },
    ],
  });
  renderUi(<HeroPriceEstimator kind="text" detail={detail} />);
  const short = screen.getByRole('button', { name: /Short Q&A/ });
  fireEvent.click(short);
  expect(screen.getByText('0.2')).toBeVisible();
  expect(screen.getByText('0.2')).toHaveTextContent(/^0\.2 Credits$/);
  expect(short).toHaveAttribute('aria-pressed', 'true');
});
test('ten image estimate labels the total rather than a single unit rate', () => {
  const detail = modelPricingFixture({
    modelName: 'batch',
    available: true,
    kind: 'image',
    textQuote: null,
    rows: [{ code: 'image', unit: 'image', priceMicro: '4001' }],
  });
  renderUi(<HeroPriceEstimator kind="image" detail={detail} />);
  expect(screen.getByText('4.001')).toBeVisible();
  expect(screen.getByText('4.001')).toHaveTextContent(/^4\.001 Credits$/);
  expect(screen.getByText('Estimated total')).toBeVisible();
});
test.each(['image', 'audio'] as const)(
  '%s comparison keeps text model token counts out of the modality row',
  (kind) => {
    const other = parsePublishedModel(publishedModelFixture(), {
      locale: 'en',
      slug: 'demo-orion-text-v1',
    });
    const model = {
      ...other,
      modelKind: kind,
      inputModalities: ['text'],
      outputModalities: [kind],
    };
    renderUi(
      <ModelComparisonMatrix
        locale="en"
        dimensions={['inputs']}
        model={model}
        comparisons={[
          { ...other, id: 'other', inputModalities: ['text', 'image'], outputModalities: ['text'] },
        ]}
      />,
    );
    const row = screen.getByRole('row', { name: /Inputs/ });
    expect(within(row).getByRole('cell', { name: 'Text · Image' })).toBeVisible();
  },
);
