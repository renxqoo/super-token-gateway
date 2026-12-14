import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ContentReadError } from '../../../lib/content/server';
import { readPublishedTestMessages } from '../../../i18n/testing/published-messages';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import {
  getPublicModelPricing,
  getPublishedModel,
  getPublishedModels,
  type PublishedModel,
} from '../../models/server';
import {
  publishedModelViewFixture,
  publishedViewPageFixture,
  remixShowcaseFixture,
  showcaseViewFixture,
} from '../../models/testing';
import { modelPricingFixture } from '../../models/testing/pricing';
import { CreativeHub } from '../creative-hub';
import { readCreativeHub } from '../creative-hub.server';
import type { HubKind } from '../creative-hub-data';

vi.mock('../../models/server', () => ({
  getPublishedModel: vi.fn(),
  getPublishedModels: vi.fn(),
  getPublicModelPricing: vi.fn(),
}));
vi.mock('../../../lib/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

function published(kind: HubKind, name: string, tag: string): PublishedModel {
  return {
    ...publishedModelViewFixture(),
    id: `id-${name}`,
    slug: name.toLowerCase(),
    name,
    modelId: `core-${name}`,
    modelKind: kind,
    tags: [{ key: tag.toLowerCase(), id: `tag-${tag}`, name: tag, description: null }],
    showcase: [
      showcaseViewFixture({
        title: `${name} work`,
        mediaUrl: `https://cdn.example/${name}`,
        mediaType: kind,
        prompt: 'An autumn night',
      }),
    ],
  };
}

function publish(models: PublishedModel[]) {
  vi.mocked(getPublishedModels).mockImplementation((_locale, query) =>
    Promise.resolve(
      publishedViewPageFixture(models.filter((model) => model.modelKind === query?.output)),
    ),
  );
  vi.mocked(getPublishedModel).mockImplementation((_locale, slug) => {
    const selected = models.find((model) => model.slug === slug);
    if (!selected) throw new Error('No matching model');
    return Promise.resolve(selected);
  });
}

beforeEach(() => {
  vi.mocked(getPublicModelPricing).mockResolvedValue({ status: 'unavailable' });
});

afterEach(() => vi.unstubAllGlobals());

async function gallery(locale: 'en' | 'ar' = 'en') {
  const data = await readCreativeHub(locale);
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={{ ...readPublishedTestMessages(locale), ...playgroundMessages(locale) }}
    >
      <CreativeHub data={data} />
    </NextIntlClientProvider>,
  );
}

test('a remix opens the matching studio publication without sending its text, and shows the matching resolution price instead of the cheapest price', async () => {
  const image = published('image', 'Opal', 'Studio Art');
  image.showcase = [
    remixShowcaseFixture(
      {
        operation: 'image.generate',
        prompt: '  Under the moon  ',
        settings: { resolution: '2K' },
        references: [],
      },
      { title: 'Moonlight' },
    ),
  ];
  publish([image]);
  vi.mocked(getPublicModelPricing).mockResolvedValue({
    status: 'available',
    models: [
      modelPricingFixture({
        modelId: 'core-Opal',
        modelName: 'core-Opal',
        trialKinds: ['image'],
        available: true,
        rows: [
          { unit: 'image', code: 'low', resolution: '1K', priceMicro: '10000' },
          {
            unit: 'image',
            code: 'high',
            resolution: '2K',
            priceMicro: '50000',
            standardPriceMicro: '200000',
          },
        ],
      }),
    ],
  });
  await gallery();
  expect(screen.getByText('$0.05/img')).toBeVisible();
  expect(screen.getByText('-75%')).toBeVisible();
  const card = screen.getByRole('article');
  expect(within(card).getByRole('link', { name: 'Remix in Studio' })).toHaveAttribute(
    'href',
    '/studio?model=opal&kind=image&showcase=00000000-0000-4000-8000-000000000904',
  );
});

test('preview copies the full untrimmed prompt and Escape restores keyboard focus to its thumbnail', async () => {
  const work = published('image', 'Opal', 'Glass');
  work.showcase = [
    showcaseViewFixture({
      title: 'Moonlight',
      mediaUrl: 'https://cdn.example/moon.png',
      prompt: '  Under the moon  ',
    }),
  ];
  publish([work]);
  vi.stubGlobal('isSecureContext', true);
  await gallery();
  const trigger = screen.getByRole('button', { name: 'Moonlight' });
  await userEvent.click(trigger);
  const dialog = await screen.findByRole('dialog', { name: 'Moonlight' });
  const copied = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
  await userEvent.click(within(dialog).getByRole('button', { name: 'Copy prompt' }));
  expect(copied).toHaveBeenCalledWith('  Under the moon  ');
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(trigger).toHaveFocus());
});

test('modality, model search and published topics intersect across the loaded gallery even when prices are unavailable', async () => {
  publish([
    published('video', 'Aster', 'Cinema'),
    published('image', 'AsterBlue', 'Cinema'),
    published('audio', 'Stone', 'Sounds'),
  ]);
  await gallery();
  expect(screen.getAllByRole('article')).toHaveLength(3);
  expect(screen.queryByText(/\$[0-9]/)).toBeNull();
  expect(screen.queryByRole('link', { name: 'Remix in Studio' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Cinema' }));
  expect(screen.getAllByRole('article')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: 'Video' }));
  expect(screen.getAllByRole('article')).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Aster work' })).toBeVisible();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '  ASTERBLUE  ' } });
  expect(screen.queryByRole('article')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
  expect(screen.getByRole('searchbox')).toHaveValue('');
  fireEvent.click(screen.getByRole('button', { name: 'Audio' }));
  expect(screen.getAllByRole('article')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Stone work' }));
  const modal = await screen.findByRole('dialog');
  expect(modal.querySelector('audio[controls]')).toHaveAttribute(
    'src',
    'https://cdn.example/Stone',
  );
  expect(within(modal).getByRole('link', { name: 'Studio' })).toHaveAttribute(
    'href',
    '/studio?model=stone&kind=audio&showcase=00000000-0000-4000-8000-000000000904',
  );
});

test('search includes prompts beyond the first batch and loading the next batch keeps each published work exactly once', async () => {
  const image = published('image', 'Opal', 'Glass');
  image.showcase = Array.from({ length: 13 }, (_, index) => ({
    ...showcaseViewFixture({
      title: `Vase ${index}`,
      mediaUrl: `https://cdn.example/${index}`,
      prompt: index === 12 ? 'Silver sky' : 'Grey sky',
    }),
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  }));
  publish([image]);
  await gallery();
  expect(screen.getAllByRole('article')).toHaveLength(12);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: ' SILVER ' } });
  expect(screen.getAllByRole('article')).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Vase 12' })).toBeVisible();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: /Load more/ }));
  expect(screen.getAllByRole('article')).toHaveLength(13);
  expect(screen.getByRole('button', { name: 'Vase 12' })).toBeVisible();
  expect(screen.queryByRole('button', { name: /Load more/ })).toBeNull();
});

test('a replaced CMS model cannot expose the wrong artwork and a partial outage keeps the remaining model visible', async () => {
  const image = published('image', 'Opal', 'Glass');
  const video = published('video', 'Aster', 'Sky');
  const audio = published('audio', 'Stone', 'Sounds');
  publish([image, video, audio]);
  vi.mocked(getPublishedModel).mockImplementation((_locale, slug) => {
    if (slug === 'stone') return Promise.reject(new ContentReadError('unavailable'));
    return Promise.resolve(slug === 'opal' ? { ...image, revision: 'different-version' } : video);
  });
  const data = await readCreativeHub('en');
  expect(data.works.map((work) => work.slug)).toEqual(['aster']);
});

test('a complete CMS failure is distinguishable from a healthy empty gallery and neither adds demo works', async () => {
  publish([]);
  expect(await readCreativeHub('en')).toEqual({ works: [], unavailable: false });
  vi.mocked(getPublishedModels).mockRejectedValue(new ContentReadError('unavailable'));
  expect(await readCreativeHub('en')).toEqual({ works: [], unavailable: true });
});

test('a video minimum is labelled as a starting rate and a nonstandard billing unit is never relabelled as seconds', async () => {
  const video = published('video', 'Azure', 'Water');
  const custom = published('video', 'Iris', 'Flower');
  publish([video, custom]);
  vi.mocked(getPublicModelPricing).mockResolvedValue({
    status: 'available',
    models: [video, custom].map((model) => ({
      modelId: model.modelId,
      modelName: model.modelId,
      available: true,
      pricingStatus: 'available',
      directoryPrice: {
        kind: 'details',
        minimum: {
          priceCredits: '17.5',
          unit: 'second',
          unitQuantity: '1',
          unitLabel: model === custom ? { en: '5s blocks' } : undefined,
        },
        discount: null,
      },
      rows: [],
      summaries: [],
    })),
  });
  await gallery();
  expect(screen.getAllByText(/\$[0-9]/)).toHaveLength(1);
  expect(screen.getByText('From $0.175/s')).toBeVisible();
});

test('Arabic gallery controls and combined filters are localized while the artwork stays in its published language', async () => {
  const image = published('image', 'Opal', 'Glass');
  image.showcase[0].title = 'وهج القمر';
  publish([image]);
  await gallery('ar');
  expect(screen.getByRole('heading', { name: 'مركز الإبداع بالذكاء الاصطناعي' })).toBeVisible();
  fireEvent.change(screen.getByRole('searchbox', { name: 'ابحث عن وصف أو نموذج…' }), {
    target: { value: 'القمر' },
  });
  expect(screen.getByRole('button', { name: 'وهج القمر' })).toBeVisible();
  expect(screen.getByRole('link', { name: 'افتح استوديو الإبداع' })).toHaveAttribute(
    'href',
    '/studio',
  );
});
