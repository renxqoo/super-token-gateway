import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { readPublicEnvelope } from '../../../lib/content/server';
import { readContentResponse } from '../../../lib/content/content-http.server';
import { getPublishedHome, readHomePreview, parsePublishedHome } from '../server';
import {
  publishedModelFixture,
  publishedCardFixture,
  publishedEnvelopeFixture,
  publishedRecordFixture,
} from '../../models/testing';
import sample from '../testing/home.generated';
vi.mock('../../../lib/content/server', async (original) => ({
  ...(await original<object>()),
  readPublicEnvelope: vi.fn(),
}));
vi.mock('../../../lib/content/content-http.server', () => ({ readContentResponse: vi.fn() }));
beforeEach(() => {
  vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'https://cms.example.test');
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

function aggregate(input = sample) {
  const {
    revision: _,
    locale: _locale,
    contentUpdatedAt,
    seo,
    translations,
    ...data
  } = structuredClone(input);
  const providers = data.providers.groups.map(({ developer }, index) => ({
    id: developer,
    title: `Studio ${index}`,
    summary: index ? '' : 'Model studio',
    logo: index ? null : sample.walkthrough.steps[0].screenshot,
  }));
  const cards = data.discovery.groups.flatMap((group) =>
    group.models.map((id) => {
      const company = data.providers.groups.find((provider) => provider.models.includes(id));
      return {
        ...publishedCardFixture(publishedModelFixture()),
        id,
        slug: `test-${id}`,
        modelKind: group.kind,
        developer: {
          id: company?.developer ?? providers[0].id,
          title: 'Developer',
          website: null,
          logo: null,
        },
      };
    }),
  );
  return {
    home: publishedRecordFixture(data, { seo, translations, updatedAt: contentUpdatedAt }),
    cards,
    providers,
    modelTotal: 24,
  };
}
const grant = 'x'.repeat(52);
function preview(data: Record<string, unknown>, expiresAt: string | null = '2026-12-01T00:05:00Z') {
  vi.mocked(readContentResponse).mockResolvedValueOnce({
    value: publishedEnvelopeFixture(data),
    etag: null,
    expiresAt,
  });
  return readHomePreview('en', grant);
}
function publish(data: Record<string, unknown>) {
  vi.mocked(readPublicEnvelope).mockResolvedValueOnce(publishedEnvelopeFixture(data));
  return getPublishedHome('en');
}
test('provider presentation uses a selected studio and preserves the complete independent catalog count', async () => {
  const result = await publish(aggregate());
  expect(result.providers[0]).toMatchObject({
    title: 'Studio 0',
    summary: 'Model studio',
    logo: { alt: 'Create an API key' },
  });
  expect(result.providers[1]).toMatchObject({ title: 'Studio 1', summary: null, logo: null });
  expect(result.modelTotal).toBe(24);
});
test.each([
  'unpublished provider',
  'wrong studio',
  'wrong kind',
  'missing example model',
  'invalid total',
  'fractional total',
  'string total',
  'unpublished with cards',
])('invalid aggregate is rejected for %s', async (condition) => {
  const input = structuredClone(sample);
  if (condition === 'missing example model')
    input.apiExamples.items[0].model = '10000000-0000-4000-8000-000000000021';
  const data = aggregate(input);
  if (condition === 'unpublished provider') data.providers.shift();
  if (condition === 'wrong studio') data.cards[0].developer.id = data.providers[1].id;
  if (condition === 'wrong kind') data.cards[0].modelKind = 'video';
  if (condition === 'invalid total') data.modelTotal = 0;
  if (condition === 'fractional total') data.modelTotal = 20.5;
  await expect(
    publish({
      ...data,
      ...(condition === 'string total' && { modelTotal: '24' }),
      ...(condition === 'unpublished with cards' && { home: null }),
    }),
  ).rejects.toMatchObject({ reason: 'invalid-response' });
});
const empty = { home: null, cards: [], providers: [], modelTotal: 18 };
test('unpublished home retains the count without exposing any editorial picks', async () => {
  await expect(publish(empty)).resolves.toEqual(empty);
  await expect(preview(empty)).rejects.toMatchObject({ reason: 'not-found' });
});
test('private preview uses the upstream expiry and omits public language links', async () => {
  const result = await preview(aggregate());
  expect(result.maxAge).toBe(300);
  expect(result.page.home?.translations).toEqual([]);
  expect(result.page.home?.hero.title).toBe('One AI API for image, video and LLM models');
});
test.each([
  ['2026-12-01T00:00:00Z', 'rejected'],
  ['2026-12-01T00:10:01Z', 'rejected'],
  [null, 'invalid-response'],
])('preview rejects invalid lifetime %s', async (expiry, reason) => {
  await expect(preview(aggregate(), expiry)).rejects.toMatchObject({ reason });
});
test('malformed grant cannot read private content', async () => {
  await expect(readHomePreview('en', 'short')).rejects.toMatchObject({ reason: 'rejected' });
  expect(readContentResponse).not.toHaveBeenCalled();
});
test('the private hero clip and its still image use separate preview media paths', () => {
  const image = sample.walkthrough.steps[0].screenshot;
  const poster = { ...image, url: `/api/content-preview/media/${image.bindingId}` };
  const url = '/api/content-preview/media/00000000-0000-4000-8000-000000000012';
  const value = {
    ...sample,
    hero: { ...sample.hero, poster, background: { mimeType: 'video/mp4', url } },
  };
  expect(parsePublishedHome(value, { locale: 'en', preview: true }).hero.background).toEqual({
    url,
    video: true,
    poster: poster.url,
  });
  expect(() => parsePublishedHome(value, { locale: 'en' })).toThrow();
});
test('optional hero image, studio artwork and dark step screenshot retain their own bindings', () => {
  const [first, second, third, ...others] = sample.walkthrough.steps;
  const result = parsePublishedHome(
    {
      ...sample,
      hero: { ...sample.hero, accent: '', background: first.screenshot },
      providers: { ...sample.providers, artwork: second.screenshot },
      walkthrough: {
        ...sample.walkthrough,
        steps: [{ ...first, darkScreenshot: third.screenshot }, second, third, ...others],
      },
    },
    { locale: 'en' },
  );
  expect(result.hero.background).toEqual({ url: first.screenshot.url, video: false });
  expect(result.providers?.artwork?.alt).toBe('Choose a model ID');
  expect(result.walkthrough.steps[0].darkScreenshot?.alt).toBe('Set the base URL');
});
test('a short benefit list, incomplete walkthrough or blank FAQ answer cannot publish', () => {
  for (const patch of [
    { benefits: { ...sample.benefits, items: sample.benefits.items.slice(1) } },
    { walkthrough: { ...sample.walkthrough, steps: sample.walkthrough.steps.slice(1) } },
    { faq: { ...sample.faq, items: [{ ...sample.faq.items[0], answer: null }] } },
  ])
    expect(() => parsePublishedHome({ ...sample, ...patch }, { locale: 'en' })).toThrow();
});

test('four full groups can include 32 distinct cards in the same publication', async () => {
  const data = structuredClone(sample);
  for (const [index, group] of data.discovery.groups.entries()) {
    for (let slot = 2; slot < 8; slot++)
      group.models.push(`00000000-0000-4000-8000-0000000000${index}${slot}`);
  }
  const result = await publish({ ...aggregate(data), modelTotal: 32 });
  expect(result.cards).toHaveLength(32);
  expect(result.home?.discovery.groups[3].models[7]).toBe('00000000-0000-4000-8000-000000000037');
});
