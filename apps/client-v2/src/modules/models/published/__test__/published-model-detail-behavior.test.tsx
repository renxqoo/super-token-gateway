import { parseModelCatalogDetail } from '../../service/core/read-model-catalog.server';
import { videoSecondDisplay } from '../../testing/video-quote';

import { modelPricingFixture } from '../../testing/model-pricing';
import { beforeEach, expect, test, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { AnchorHTMLAttributes } from 'react';
import type { AbstractIntlMessages } from 'next-intl';
import { publishedModelFixture } from '../../testing/published-model';
import { parsePublishedModel } from '../../service/cms/parse-published-model.server';
import { PublishedModelDetail } from '../published-model-detail';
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
function demoModel() {
  return parsePublishedModel(publishedModelFixture(), { locale: 'en', slug: 'demo-orion-text-v1' });
}
function detail(props: Omit<Parameters<typeof PublishedModelDetail>[0], 'formattingLocale'>) {
  return PublishedModelDetail({ ...props, formattingLocale: 'en' });
}
beforeEach(() => window.history.replaceState({}, '', '/en/models/demo-orion-text-v1'));

import { renderRuntime as render, noCatalog } from './runtime-test-fixture';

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

test('B-CMS-DATE source and review dates use the active locale with UTC instead of raw CMS timestamps', async () => {
  const model = demoModel();
  const { container } = render(await detail({ model, locale: 'en', catalog: noCatalog }));
  const dates = container.querySelectorAll('time');
  expect(dates.length).toBe(1);
  for (const date of dates) expect(date).toHaveTextContent('Oct 22, 2026');
});

test('Core rates have a separate link and section after CMS model facts while Studio remains accessible', async () => {
  const model = demoModel();
  render(
    await detail({
      model,
      locale: 'en',
      catalogHref: '/models?search=Orion&sort=name#results',
      catalog: {
        status: 'available',
        detail: modelPricingFixture({
          modelName: model.modelId,
          kind: 'text',
          available: true,
          priceVersion: 1,
          rows: [
            {
              discounted: false,
              category: 'input' as const,
              discount: null,
              durationPrices: [],
              code: 'input',
              unit: 'million_tokens',
              priceMicro: '10000',
              resolution: null,
              durations: [],
              generateAudio: null,
            },
            {
              discounted: false,
              category: 'output' as const,
              discount: null,
              durationPrices: [],
              code: 'output',
              unit: 'million_tokens',
              priceMicro: '20000',
              resolution: null,
              durations: [],
              generateAudio: null,
            },
          ],
          textQuote: {
            id: model.modelId,
            available: true,
            currency: 'CREDITS',
            microPerCredit: 10000,
            inputPricePerMillion: '10000',
            outputPricePerMillion: '20000',
            inputLimit: 32000,
            outputLimit: 4096,
            priceVersion: 1,
          },
        }),
      },
      children: <div>Paid Studio</div>,
    }),
  );
  const navigation = within(screen.getByRole('navigation', { name: 'Model details' }));
  const prices = screen.getByRole('region', { name: 'Pricing' });
  const overview = screen.getByRole('region', { name: 'About this model' });
  expect(overview).toAppearBefore(prices);
  const priceLink = navigation.getByRole('link', { name: 'Pricing' });
  const aboutLink = navigation.getByRole('link', { name: 'About this model' });
  expect(aboutLink).toAppearBefore(priceLink);
  expect(priceLink).toHaveAttribute('href', `#${prices.id}`);
  expect(aboutLink).toHaveAttribute('href', `#${overview.id}`);
  expect(aboutLink).toAppearBefore(navigation.getByRole('link', { name: 'API access' }));
  const pricing = within(prices);
  expect(pricing.queryByText('4,096 tokens')).not.toBeInTheDocument();
  expect(within(overview).getByText('4,096 tokens')).toBeVisible();
  expect(within(overview).getByText('32,000 tokens')).toBeVisible();
  const rates = within(pricing.getByRole('table'));
  expect(rates.getByTitle('1 credits / 1M tokens')).toBeVisible();
  expect(rates.getByTitle('2 credits / 1M tokens')).toBeVisible();
  fireEvent.click(screen.getByRole('link', { name: 'Playground' }));
  await waitFor(() => expect(screen.getByText('Paid Studio')).toBeVisible());
  expect(screen.getByRole('link', { name: 'Playground' })).toHaveAttribute('href', '#studio');
  for (const id of screen.getAllByText(model.modelId, { selector: 'code' }))
    expect(id).toHaveAttribute('dir', 'ltr');
  fireEvent.click(screen.getAllByRole('link', { name: 'API access' })[0]);
  expect(screen.getByText('Hello', { selector: 'code' })).toBeVisible();
  const docs = screen.getAllByRole('link', { name: 'Read the documentation' });
  expect(docs.map((link) => link.getAttribute('href'))).toEqual([
    'https://docs.oneaster.ai/en',
    '/en/docs',
  ]);
});

test('an unavailable optional CMS related list keeps the model facts and real Core unavailable pricing visible', async () => {
  const model = demoModel();
  render(await detail({ model, locale: 'en', catalog: { status: 'unavailable' }, related: null }));
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Local Demo Orion');
  fireEvent.click(screen.getByRole('link', { name: 'Pricing' }));
  expect(screen.getByRole('region', { name: 'Pricing' })).toBeVisible();
  fireEvent.click(screen.getByRole('link', { name: 'Pricing' }));
  expect(
    within(screen.getByRole('region', { name: 'About this model' })).getByText('32,000 tokens'),
  ).toBeVisible();
  const price = within(screen.getByRole('region', { name: 'Pricing' }));
  expect(price.getByRole('status')).toHaveTextContent('Unable to connect.');
  expect(price.getByText('—', { exact: true })).toBeVisible();
  expect(screen.getByRole('heading', { name: 'Related Models' })).toBeVisible();
  expect(screen.getAllByRole('status')).toHaveLength(2);
});

test('regression: model details keep the Core price when CMS trial bindings are absent', async () => {
  const source = publishedModelFixture();
  source.requestExamples = [];
  const model = parsePublishedModel(source, { locale: 'en', slug: 'demo-orion-text-v1' });
  render(
    await detail({
      model,
      locale: 'en',
      catalog: {
        status: 'available',
        detail: modelPricingFixture({
          modelName: model.modelId,
          kind: 'text',
          available: true,
          rows: [
            {
              discounted: false,
              category: 'input' as const,
              discount: null,
              durationPrices: [],
              code: 'input',
              unit: 'million_tokens',
              priceMicro: '10000',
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
  fireEvent.click(
    within(screen.getByRole('navigation', { name: 'Model details' })).getByRole('link', {
      name: 'Pricing',
    }),
  );
  expect(
    within(screen.getByRole('region', { name: 'Pricing' })).getByTitle('1 credits / 1M tokens'),
  ).toBeVisible();
});

test('regression: CMS tags that repeat a task label appear once instead of twice in the overview', async () => {
  const parsed = parsePublishedModel(publishedModelFixture(), {
    locale: 'en',
    slug: 'demo-orion-text-v1',
  });
  const model = {
    ...parsed,
    tags: [
      { id: 'coding', key: 'coding', name: 'coding', description: null },
      { id: 'long', key: 'long', name: 'Long context', description: null },
    ],
  };
  render(await detail({ model, locale: 'en', catalog: noCatalog }));
  const overview = within(screen.getByRole('region', { name: 'About this model' }));
  expect(overview.getAllByText(/^coding$/i)).toHaveLength(1);
  expect(overview.getByText('Long context')).toBeVisible();
});

test('regression: video detail lists generation and reference input as separate per-second rates', async () => {
  const model = { ...demoModel(), modelKind: 'video' as const };
  const entry = parseModelCatalogDetail({
    data: {
      model: {
        model_name: model.modelId,
        enable_groups: ['default'],
        supported_endpoint_types: ['openai-video'],
        pricing: {
          display: {
            ...videoSecondDisplay({ '720p': '0.1', '1080p': '0.00000001' }),
            usage_fields: [
              {
                key: 'duration',
                unit: 'second',
                unit_quantity: '1',
                label: { en: 'Output video' },
              },
              {
                key: 'input_duration',
                unit: 'second',
                unit_quantity: '1',
                label: { en: 'Reference video' },
              },
            ],
            rows: [
              {
                when: { resolution: '720p' },
                base_price_usd: '0',
                prices: { duration: '0.1', input_duration: '0.03' },
              },
              {
                when: { resolution: '1080p' },
                base_price_usd: '0',
                prices: { duration: '0.00000001' },
              },
            ],
            examples: [
              {
                label: '5 seconds output + 2 seconds reference',
                facts: { duration: 5, input_duration: 2 },
                amount_usd: '0.5',
              },
            ],
          },
        },
      },
    },
  });
  render(await detail({ model, locale: 'en', catalog: { status: 'available', detail: entry } }));
  const hero = within(screen.getByRole('complementary', { name: 'Price' }));
  expect(hero.getByText('Output video', { selector: 'p' })).toBeVisible();
  expect(hero.queryByText('Reference video')).not.toBeInTheDocument();
  expect(hero.getByText('$0.00000001')).toBeVisible();
  expect(hero.getByRole('link', { name: 'Specifications' })).toHaveAttribute('href', '#pricing');

  const pricing = within(screen.getByRole('region', { name: 'Pricing' }));
  expect(pricing.getAllByRole('columnheader').map((heading) => heading.textContent)).toEqual([
    'Specifications',
    'Price',
  ]);
  const outputAt720p = within(pricing.getByRole('row', { name: /720p.*Output video/ }));
  expect(outputAt720p.getByText('10').parentElement).toHaveTextContent('10 credits / seconds');
  expect(outputAt720p.getAllByRole('cell')).toHaveLength(1);
  const reference = within(pricing.getByRole('row', { name: /720p.*Reference video/ }));
  expect(reference.getByTitle('3 credits / seconds')).toBeVisible();
  expect(pricing.queryByText('No public quote')).not.toBeInTheDocument();
  const outputAt1080p = within(pricing.getByRole('row', { name: /1080p/ }));
  expect(outputAt1080p.getByText('0.000001')).toBeVisible();
  fireEvent.click(pricing.getByRole('button', { name: 'USD' }));
  expect(outputAt720p.getByText('$0.10')).toBeVisible();
  expect(outputAt1080p.getByText('$0.00000001')).toBeVisible();
  expect(pricing.queryByText('5 seconds output + 2 seconds reference')).not.toBeInTheDocument();
  expect(pricing.queryByText('Examples')).not.toBeInTheDocument();
});

test('regression: video detail omits the official Token rate when the listed price is per second', async () => {
  const model = { ...demoModel(), modelKind: 'video' as const };
  const entry = parseModelCatalogDetail({
    data: {
      model: {
        model_name: model.modelId,
        enable_groups: ['default'],
        supported_endpoint_types: ['openai-video'],
        pricing: { display: videoSecondDisplay({ '480p': '0.14' }) },
        official_price: { currency: 'USD', unit: 'per_million_tokens', rates: { output: '10.7' } },
      },
    },
  });
  render(await detail({ model, locale: 'en', catalog: { status: 'available', detail: entry } }));

  const hero = within(screen.getByRole('complementary', { name: 'Price' }));
  expect(hero.queryByText(/1,070 credits/)).not.toBeInTheDocument();

  const pricing = within(screen.getByRole('region', { name: 'Pricing' }));
  expect(pricing.queryByText('1,070 credits / 1,000,000 tokens')).not.toBeInTheDocument();
  expect(pricing.queryByText('No public quote')).not.toBeInTheDocument();
  const row = within(pricing.getByRole('row', { name: /480p/ }));
  expect(row.getByText('14')).toBeVisible();
  expect(row.getAllByRole('cell')).toHaveLength(1);
  expect(
    screen.queryByText('Public Core prices are current quotes, not a locked rate.'),
  ).not.toBeInTheDocument();
});

async function renderVideoPricing(highResolutionPrice: string) {
  const model = { ...demoModel(), modelKind: 'video' as const };
  const display = videoSecondDisplay({ '720p': '0.1125', '1080p': highResolutionPrice });
  const entry = parseModelCatalogDetail({
    data: {
      model: {
        model_name: model.modelId,
        enable_groups: ['default'],
        supported_endpoint_types: ['openai-video'],
        pricing: {
          display: {
            ...display,
            condition_fields: [
              ...display.condition_fields,
              { key: 'generate_audio', values: [false, true], label: { en: 'Generated audio' } },
            ],
            rows: display.rows.map((row) => ({
              ...row,
              when: { ...row.when, generate_audio: row.when.resolution === '1080p' },
            })),
          },
        },
        official_price: { currency: 'USD', unit: 'per_second', rates: { price: '0.14' } },
      },
    },
  });
  render(await detail({ model, locale: 'en', catalog: { status: 'available', detail: entry } }));
  const pricing = within(screen.getByRole('region', { name: 'Pricing' }));
  const discount = within(pricing.getByRole('row', { name: /720p/ }));
  expect(pricing.getByRole('columnheader', { name: 'Price' })).toBeVisible();
  expect(discount.getByText('11.25')).toBeVisible();
  expect(discount.getByText('Generated audio')).toBeVisible();
  expect(discount.getByText('Disabled')).toBeVisible();
  const highResolution = within(pricing.getByRole('row', { name: /1080p/ }));
  return { pricing, discount, highResolution };
}

test('a video rate just above market hides comparisons without changing the hero price', async () => {
  const { pricing, discount, highResolution } = await renderVideoPricing('0.14000000000000000001');
  const hero = within(screen.getByRole('complementary', { name: 'Price' }));
  expect(hero.getByText('11.25')).toBeVisible();
  expect(hero.getByText('−19.6%')).toBeVisible();
  expect(pricing.queryByRole('columnheader', { name: 'Discount' })).not.toBeInTheDocument();
  expect(pricing.queryByRole('columnheader', { name: 'Market price' })).not.toBeInTheDocument();
  expect(discount.getAllByRole('cell')).toHaveLength(1);
  expect(highResolution.getAllByRole('cell')).toHaveLength(1);
  expect(highResolution.getByText('14.000000000000000001')).toBeVisible();
});

test('equal video rates keep the comparison for a discounted lower resolution', async () => {
  const { pricing, discount, highResolution } = await renderVideoPricing('0.14');
  expect(pricing.getByRole('columnheader', { name: 'Discount' })).toBeVisible();
  expect(pricing.getByRole('columnheader', { name: 'Market price' })).toBeVisible();
  expect(discount.getByText('14').closest('del')).toBeVisible();
  expect(discount.getByText('19.6%').parentElement).toHaveTextContent('↓ 19.6%');
  fireEvent.click(pricing.getByRole('button', { name: 'USD' }));
  expect(discount.getByText('$0.1125')).toBeVisible();
  expect(discount.getByText('$0.14').closest('del')).toBeVisible();
  expect(highResolution.getAllByRole('cell')[1].querySelector('del')).toHaveTextContent('$0.14');
  expect(highResolution.getAllByRole('cell').at(-1)).toHaveTextContent(/^—$/);
});
