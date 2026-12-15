import { modelPricingFixture } from '../../models/testing/pricing';
import { showcaseViewFixture } from '../../models/testing';
import { beforeEach, expect, test, vi } from 'vitest';
import { getLocaleMessages } from '../../../i18n/server';
import { ContentReadError } from '../../../lib/content/server';
import { getPublishedModel, getPublishedModels, readModelCatalog } from '../../models/server';
import { publishedModelViewFixture, publishedViewPageFixture } from '../../models/testing';
import { readPublishedTestMessages } from '../../../i18n/testing/published-messages';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { creationMessages } from '../../../i18n/testing/creation-messages';
import { readCreation, readCreationQuery } from '../server';

vi.mock('../../../i18n/server', () => ({ getLocaleMessages: vi.fn() }));
vi.mock('../../models/server', async (original) => ({
  ...(await original<object>()),
  getPublishedModel: vi.fn(),
  getPublishedModels: vi.fn(),
  readModelCatalog: vi.fn(),
}));
function model(slug = 'published-image') {
  return {
    ...publishedModelViewFixture(),
    slug,
    modelKind: 'image' as const,
    modelId: 'core-image-id',
    inputModalities: ['text', 'image'],
    outputModalities: ['image'],
    tasks: ['image-generation', 'image-editing'],
    requestExamples: [],
    showcase: [
      showcaseViewFixture({
        key: 'image-example',
        title: 'Real CMS title',
        description: 'Real CMS description',
        prompt: 'Actual CMS prompt',
        mediaType: 'image' as const,
        mediaUrl: 'https://content.example/artwork.png',
        settings: { resolution: '2K' },
        provenance: { kind: 'model-output' as const, sourceLabel: 'CMS attribution' },
      }),
    ],
  };
}
beforeEach(() => {
  vi.mocked(getLocaleMessages).mockResolvedValue({
    ...readPublishedTestMessages('en'),
    ...playgroundMessages('en'),
    creation: creationMessages,
  });
  vi.mocked(getPublishedModels).mockResolvedValue(publishedViewPageFixture([model()]));
  vi.mocked(getPublishedModel).mockResolvedValue(model());
  vi.mocked(readModelCatalog).mockResolvedValue({
    status: 'available',
    detail: modelPricingFixture({
      modelName: 'core-image-id',
      displayName: 'Internal Core display label',
      kind: 'image',
      available: true,
      textQuote: null,
      rows: [
        {
          discounted: false,
          category: 'image' as const,
          discount: null,
          durationPrices: [],
          code: 'image',
          unit: 'image',
          resolution: '2K',
          durations: [],
          priceMicro: '40000',
          generateAudio: null,
        },
      ],
      mediaGeneration: {
        modelId: 'core-image-id',
        kind: 'image',
        text: true,
        references: 8,
        minPrompt: 1,
        maxPrompt: 20000,
        specifications: [{ resolution: '2K', aspectRatios: ['1:1', '16:9'] }],
      },
    }),
  });
});
test.each([
  { model: ['a', 'b'] },
  { kind: ['image', 'video'] },
  { kind: 'embedding' },
  { model: '../private' },
  { page: '0' },
  { page: '' },
  { page: ['1', '2'] },
  { search: 'Blue' },
  { search: '' },
  { unknown: 'value' },
])('invalid or repeated creation entry is rejected before reading CMS: %j', (query) => {
  expect(() => readCreationQuery(query)).toThrow(ContentReadError);
});
test('default selects a real CMS candidate and uses the distinct Core model id for executable capabilities and price', async () => {
  const data = await readCreation('en', readCreationQuery({}));
  expect(getPublishedModels).toHaveBeenCalledWith('en', {
    output: 'image',
    sort: 'order',
    limit: 20,
    page: 1,
  });
  expect(readModelCatalog).toHaveBeenCalledWith('core-image-id', undefined, 'en');
  expect(data.studio?.model).toMatchObject({
    id: 'core-image-id',
    slug: 'published-image',
    name: model().name,
  });
  expect(data.studio?.capabilities).toMatchObject({ kind: 'image', references: 8 });
  expect(data.studio?.rates?.[0].priceMicro).toBe('40000');
  expect(data.studio?.examples[0]).toMatchObject({
    description: 'Real CMS description',
    provenance: { sourceLabel: 'CMS attribution' },
  });
});

test('regression: slow interface publication does not delay the independent selected model read', async () => {
  const messages = await getLocaleMessages('en');
  const held = Promise.withResolvers<typeof messages>();
  vi.mocked(getLocaleMessages).mockReturnValue(held.promise);
  const reading = readCreation('en', readCreationQuery({ model: 'published-image' }));
  await vi.waitFor(() => expect(getPublishedModel).toHaveBeenCalledWith('en', 'published-image'));
  held.resolve(messages);
  expect((await reading).selectedModel?.slug).toBe('published-image');
});

test('regression: a slow candidate list does not delay the selected model Core read', async () => {
  const held = Promise.withResolvers<Awaited<ReturnType<typeof getPublishedModels>>>();
  vi.mocked(getPublishedModels).mockReturnValue(held.promise);
  const reading = readCreation('en', readCreationQuery({ model: 'published-image' }));
  await vi.waitFor(() =>
    expect(readModelCatalog).toHaveBeenCalledWith('core-image-id', undefined, 'en'),
  );
  held.resolve(publishedViewPageFixture([model()]));
  expect((await reading).studio?.model.id).toBe('core-image-id');
});
test('explicit deep link outside the candidate page remains selected while the selector uses requested pagination', async () => {
  vi.mocked(getPublishedModel).mockResolvedValue(model('beyond-first-page'));
  vi.mocked(getPublishedModels).mockResolvedValue(
    publishedViewPageFixture([model()], { page: 2, totalDocs: 41 }),
  );
  const data = await readCreation(
    'en',
    readCreationQuery({ model: 'beyond-first-page', page: '2' }),
  );
  expect(data.studio?.model.slug).toBe('beyond-first-page');
  expect(data.models.map(({ slug }) => slug)).toEqual(['published-image']);
  expect(data.hasNextPage).toBe(true);
  expect(getPublishedModels).toHaveBeenCalledWith('en', {
    output: 'image',
    sort: 'order',
    limit: 20,
    page: 2,
  });
});
test('kind conflict is rejected instead of silently executing another model', async () => {
  await expect(
    readCreation('en', readCreationQuery({ model: 'published-image', kind: 'video' })),
  ).rejects.toThrow(ContentReadError);
});
test('unrelated Core identity cannot provide executable capabilities or rates', async () => {
  const catalog = await readModelCatalog('core-image-id');
  if (catalog.status !== 'available' || !catalog.detail) throw new Error('Missing test catalog');
  vi.mocked(readModelCatalog).mockResolvedValue({
    status: 'available',
    detail: { ...catalog.detail, modelName: 'different-model' },
  });
  const data = await readCreation('en', readCreationQuery({}));
  expect(data.studio?.model.availability).toBe('unavailable');
  expect(data.studio?.capabilities).toBeUndefined();
  expect(data.studio?.rates).toBeUndefined();
  expect(data.studio?.examples).toHaveLength(1);
});
test('empty CMS produces no invented model or templates', async () => {
  vi.mocked(getPublishedModels).mockResolvedValue(publishedViewPageFixture([]));
  const data = await readCreation('en', readCreationQuery({}));
  expect(data.models).toEqual([]);
  expect(data.selectedModel).toBeNull();
  expect(data.studio).toBeUndefined();
});

test('model selection metadata uses published assets and labels, including a selected model outside the candidate page', async () => {
  const candidate = {
    ...model(),
    logo: null,
    developerLogo: {
      url: 'https://cms.example/provider.svg',
      alt: 'Provider',
      width: 16,
      height: 16,
    },
    tags: [
      { id: 'tag-new', key: 'new', name: 'Published new label', description: null },
      { id: 'tag-other', key: 'unrelated', name: 'Other tag', description: null },
    ],
  };
  vi.mocked(getPublishedModels).mockResolvedValue(publishedViewPageFixture([candidate]));
  vi.mocked(getPublishedModel).mockResolvedValue({
    ...model('outside-page'),
    summary: 'Selected model published summary',
    tags: [{ id: 'tag-hot', key: 'hot', name: 'Published hot label', description: null }],
  });
  const data = await readCreation('en', readCreationQuery({ model: 'outside-page' }));
  expect(data.models[0]).toMatchObject({
    logo: 'https://cms.example/provider.svg',
    badges: [{ kind: 'new', label: 'Published new label' }],
  });
  expect(data.selectedModel).toMatchObject({
    slug: 'outside-page',
    summary: 'Selected model published summary',
    badges: [{ kind: 'hot', label: 'Published hot label' }],
  });
});
test('missing optional creation publication disables this page without injecting local messages', async () => {
  const publication = readPublishedTestMessages('en');
  Reflect.deleteProperty(publication, 'creation');
  vi.mocked(getLocaleMessages).mockResolvedValue(publication);
  await expect(readCreation('en', readCreationQuery({}))).rejects.toMatchObject({
    reason: 'invalid-response',
  });
});
test('CMS failure stays unavailable rather than returning fixture templates', async () => {
  vi.mocked(getPublishedModels).mockRejectedValue(new ContentReadError('unavailable'));
  await expect(readCreation('en', readCreationQuery({}))).rejects.toMatchObject({
    reason: 'unavailable',
  });
});

test('default selection continues past a page whose output tag belongs to a different presentation kind', async () => {
  vi.mocked(getPublishedModels)
    .mockResolvedValueOnce(
      publishedViewPageFixture([{ ...model('text-with-image-output'), modelKind: 'text' }], {
        page: 1,
        totalDocs: 21,
      }),
    )
    .mockResolvedValueOnce(
      publishedViewPageFixture([model('actual-image')], { page: 2, totalDocs: 21 }),
    );
  vi.mocked(getPublishedModel).mockResolvedValue(model('actual-image'));
  const data = await readCreation('en', readCreationQuery({}));
  expect(data.studio?.model.slug).toBe('actual-image');
  expect(getPublishedModel).toHaveBeenCalledWith('en', 'actual-image');
});

test('Core outage preserves the published model and examples with an unknown execution state and no invented price', async () => {
  vi.mocked(readModelCatalog).mockResolvedValue({ status: 'unavailable' });
  const data = await readCreation('en', readCreationQuery({}));
  expect(data.studio?.model).toMatchObject({ slug: 'published-image', availability: 'unknown' });
  expect(data.studio?.examples).toHaveLength(1);
  expect(data.studio?.capabilities).toBeUndefined();
  expect(data.studio?.rates).toBeUndefined();
});

test('text Studio requires a matching Core chat model to enable execution', async () => {
  const chat = {
    ...model('text-chat'),
    modelKind: 'text' as const,
    requestExamples: [],
    outputModalities: ['text'],
    tasks: ['chat'],
    showcase: [],
  };
  vi.mocked(getPublishedModel).mockResolvedValue(chat);
  vi.mocked(getPublishedModels).mockResolvedValue(publishedViewPageFixture([chat]));
  vi.mocked(readModelCatalog).mockResolvedValue({
    status: 'available',
    detail: modelPricingFixture({
      modelName: chat.modelId,
      kind: 'text',
      supportsChat: true,
      available: true,
      textQuote: null,
      rows: [],
    }),
  });
  const page = await readCreation('en', readCreationQuery({ kind: 'text' }));
  expect(page.chat?.model.slug).toBe('text-chat');
  expect(page.chat?.model.availability).toBeUndefined();
  expect(page.studio).toBeUndefined();
  vi.mocked(readModelCatalog).mockResolvedValue({ status: 'available', detail: null });
  const unavailable = await readCreation('en', readCreationQuery({ kind: 'text' }));
  expect(unavailable.chat?.model.availability).toBe('unavailable');
});

test('audio selects the available Core operations and keeps an explicitly requested unavailable model', async () => {
  const music = {
    ...model('music'),
    modelKind: 'audio' as const,
    modelId: 'music',
    requestExamples: [],
    outputModalities: ['audio'],
    tasks: ['music-generation'],
    showcase: [],
  };
  const speech = { ...music, slug: 'voice', modelId: 'voice', tasks: ['speech-generation'] };
  vi.mocked(getPublishedModel).mockImplementation((_, slug) =>
    Promise.resolve(slug === 'music' ? music : speech),
  );
  vi.mocked(getPublishedModels).mockResolvedValue(publishedViewPageFixture([music, speech]));
  vi.mocked(readModelCatalog).mockImplementation((id) =>
    Promise.resolve({
      status: 'available',
      detail:
        id === 'music'
          ? null
          : modelPricingFixture({
              modelName: speech.modelId,
              kind: 'text',
              audioCapabilities: { operations: ['speech', 'transcribe'] },
              available: true,
              textQuote: null,
              rows: [],
            }),
    }),
  );
  const page = await readCreation('en', readCreationQuery({ kind: 'audio' }));
  expect(page.audio?.model.slug).toBe('voice');
  expect(page.audio?.capabilities?.operations).toEqual(['speech', 'transcribe']);
  const selected = await readCreation('en', readCreationQuery({ kind: 'audio', model: 'music' }));
  expect(selected.audio?.model.slug).toBe('music');
  expect(selected.audio?.model.availability).toBe('unavailable');
});

test('an unavailable video candidate does not hide a later supported animation target', async () => {
  const image = model();
  const unavailable = {
    ...image,
    modelKind: 'video' as const,
    modelId: 'offline',
    slug: 'offline',
    tasks: ['video-generation'],
    outputModalities: ['video'],
    requestExamples: [],
    showcase: [],
  };
  const video = { ...unavailable, modelId: 'frames', slug: 'frames' };
  vi.mocked(getPublishedModels)
    .mockResolvedValueOnce(publishedViewPageFixture([image]))
    .mockResolvedValue(publishedViewPageFixture([unavailable, video]));
  vi.mocked(getPublishedModel)
    .mockResolvedValueOnce(image)
    .mockResolvedValueOnce(unavailable)
    .mockResolvedValue(video);
  const imagePrice = await readModelCatalog(image.modelId);
  vi.mocked(readModelCatalog)
    .mockResolvedValueOnce(imagePrice)
    .mockResolvedValueOnce({ status: 'unavailable' })
    .mockResolvedValue({
      status: 'available',
      detail: modelPricingFixture({
        modelName: video.modelId,
        kind: 'video',
        available: true,
        textQuote: null,
        rows: [{ code: 'video', unit: 'second', priceMicro: '60000' }],
        mediaGeneration: {
          kind: 'video',
          modelId: video.modelId,
          text: true,
          references: 1,
          minPrompt: 1,
          maxPrompt: 200,
          aspectRatios: ['16:9'],
          specifications: [{ resolution: '720p', durations: [5] }],
          cameraFixed: false,
          generateAudio: false,
        },
      }),
    });
  const page = await readCreation('en', readCreationQuery({ kind: 'image' }));
  expect(page.studio?.animation?.model.slug).toBe('frames');
  const selected = await readCreation('en', readCreationQuery({ kind: 'video', model: 'frames' }));
  expect(selected.studio?.rates).toMatchObject([{ unit: 'second', priceMicro: '60000' }]);
});

test('Core capabilities and external documentation work with no CMS tasks, guide or examples', async () => {
  const url = 'https://docs.example.test/image';
  vi.mocked(getPublishedModel).mockResolvedValue({
    ...model(),
    documentationUrl: url,
    integrationGuide: null,
    tasks: [],
  });
  const data = await readCreation(
    'en',
    readCreationQuery({ kind: 'image', model: 'published-image' }),
  );
  expect(data.selectedModel).toMatchObject({ apiHref: url });
  expect(data.studio?.capabilities).toMatchObject({
    modelId: 'core-image-id',
    text: true,
    references: 8,
  });
});
