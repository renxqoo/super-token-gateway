import { modelPricingFixture } from '../../../../../modules/models/testing/pricing';
import { renderToReadableStream } from 'react-dom/server';
import { beforeEach, expect, test, vi } from 'vitest';
import { TestLocaleProvider } from '../../../../../i18n/testing/locale-provider';
import type { PricingDirectoryResource } from '../../../../../modules/pricing';
import type * as Navigation from '../../../../../lib/navigation';
import Page, { generateMetadata } from '../page';
import { ContentReadError } from '../../../../../lib/content/server';
import { publishedSiteFixture } from '../../../../../modules/site/testing';

const upstream = vi.hoisted(() => ({
  directory: vi.fn(),
  languages: vi.fn(),
  home: vi.fn(),
  site: vi.fn(),
}));
vi.mock('../../../../../i18n/server', () => ({
  getInterfaceLanguages: upstream.languages,
  getPageInterface: async () => ({
    messages: (await import('../../../../../i18n/testing/messages')).testMessages.en,
  }),
}));
vi.mock('../../published-pages', () => ({
  readPublicLocale: () => Promise.resolve('en'),
  readPublishedHome: upstream.home,
}));
vi.mock('../../../../../modules/pricing/server', async (original) => ({
  ...(await original<object>()),
  readPricingDirectory: upstream.directory,
}));
vi.mock('../../../../../modules/site/server', async (original) => ({
  ...(await original<object>()),
  getPublishedSite: upstream.site,
}));
vi.mock('../../../../../lib/navigation', async (original) => ({
  ...(await original<typeof Navigation>()),
  useRouter: () => ({ refresh: vi.fn() }),
}));

const resource: PricingDirectoryResource = {
  status: 'ready',
  pricesUnavailable: false,
  categories: [],
  entries: [
    {
      id: 'published-model',
      slug: 'published-model',
      modelId: 'core/published-model',
      name: 'Published priced model',
      developer: 'Published developer',
      category: 'text',
      modelKind: 'text',
      priceUnavailable: false,
      contextWindowTokens: null,
      price: modelPricingFixture({
        modelId: 'core/published-model',
        modelName: 'core/published-model',
        available: true,
        priceVersion: 1,
        rows: [
          {
            discounted: false,
            category: 'input' as const,
            discount: null,
            durationPrices: [],
            resolution: null,
            durations: [],
            generateAudio: null,
            code: 'input',
            priceMicro: '1000000',
            unit: 'million_tokens',
          },
          {
            discounted: false,
            category: 'output' as const,
            discount: null,
            durationPrices: [],
            resolution: null,
            durations: [],
            generateAudio: null,
            code: 'output',
            priceMicro: '2000000',
            unit: 'million_tokens',
          },
        ],
      }),
    },
  ],
};

beforeEach(() => {
  upstream.site.mockReset().mockResolvedValue(publishedSiteFixture());
  upstream.languages.mockReset().mockResolvedValue({ locales: [{ code: 'en', htmlLang: 'en' }] });
  upstream.home.mockReset().mockResolvedValue(null);
  upstream.directory.mockReset().mockResolvedValue(resource);
});

test('regression: full pricing starts its independent directory while home editorial content is slow', async () => {
  const held = Promise.withResolvers<null>();
  upstream.home.mockReturnValue(held.promise);
  const rendering = Page({ searchParams: Promise.resolve({ pricing: 'full' }) });
  try {
    await vi.waitFor(() => expect(upstream.directory).toHaveBeenCalledWith('en'));
  } finally {
    held.resolve(null);
  }
  await rendering;
});

async function document(complete: boolean) {
  const page = await Page({
    searchParams: Promise.resolve(complete ? { pricing: 'full' } : {}),
  });
  const stream = await renderToReadableStream(<TestLocaleProvider>{page}</TestLocaleProvider>);
  await stream.allReady;
  return new DOMParser().parseFromString(await new Response(stream).text(), 'text/html');
}

test('complete pricing does not leave real rates hidden behind a script-dependent streamed fragment', async () => {
  const rendered = await document(true);
  const table = rendered.querySelector('table');
  expect(table).not.toBeNull();
  expect(table?.closest('[hidden]')).toBeNull();
  expect(table).toHaveTextContent('Published priced model');
  expect(table).toHaveTextContent('$1.00 / $2.00');
  expect(table).toHaveTextContent('1M tokens');
  expect(upstream.directory).toHaveBeenCalledWith('en');
});

test('ordinary pricing keeps progressive output and an actionable native complete link', async () => {
  const pending = Promise.withResolvers<PricingDirectoryResource>();
  upstream.directory.mockReturnValueOnce(pending.promise);
  const page = await Page({ searchParams: Promise.resolve({}) });
  const stream = await renderToReadableStream(<TestLocaleProvider>{page}</TestLocaleProvider>);
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let html = decoder.decode((await reader.read()).value, { stream: true });
  pending.resolve(resource);
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read())
    html += decoder.decode(chunk.value, { stream: true });
  const rendered = new DOMParser().parseFromString(html + decoder.decode(), 'text/html');
  expect(rendered.querySelector('table')?.closest('[hidden]')).not.toBeNull();
  expect(rendered.querySelector('noscript a')).toHaveAttribute(
    'href',
    '/pricing?pricing=full#model-rates',
  );
});

test('regression: a CMS outage does not reject pricing metadata', async () => {
  upstream.languages.mockRejectedValue(new ContentReadError('unavailable'));
  expect(await generateMetadata()).toEqual({ robots: { index: false, follow: false } });
});
