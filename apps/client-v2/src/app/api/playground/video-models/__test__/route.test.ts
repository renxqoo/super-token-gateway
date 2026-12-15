import { modelPricingFixture } from '../../../../../modules/models/testing/pricing';
import { beforeEach, expect, test, vi } from 'vitest';
import {
  getPublishedModels,
  getPublishedModel,
  readModelCatalog,
} from '../../../../../modules/models/server';
import { publishedModelViewFixture } from '../../../../../modules/models/testing';
import { GET } from '../route';
vi.mock('../../../../../modules/models/server', () => ({
  getPublishedModels: vi.fn(),
  getPublishedModel: vi.fn(),
  readModelCatalog: vi.fn(),
}));
beforeEach(() => vi.clearAllMocks());

test('image-to-video selection includes supported video models in custom CMS taxonomy categories', async () => {
  const model = publishedModelViewFixture();
  model.modelKind = 'video';
  model.category.key = 'custom-cinema';
  model.modelId = 'runway';
  model.slug = 'custom-cinema-model';
  model.inputModalities = ['image', 'text'];
  model.outputModalities = ['video'];
  model.tasks = ['video-generation'];
  model.requestExamples = [];
  vi.mocked(getPublishedModels).mockResolvedValue({
    docs: [model],
    page: 1,
    limit: 20,
    totalDocs: 1,
    totalPages: 1,
    hasNextPage: false,
    hasPrevPage: false,
    facets: {
      locale: 'en',
      categories: [],
      developers: [],
      tasks: [],
      inputModalities: [],
      outputModalities: [],
      capabilities: [],
    },
  });
  vi.mocked(getPublishedModel).mockResolvedValue(model);
  vi.mocked(readModelCatalog).mockResolvedValue({
    status: 'available',
    detail: modelPricingFixture({
      kind: 'video',
      modelName: 'runway',
      available: true,
      rows: [
        {
          code: 'video-0',
          unit: 'second',
          priceMicro: '4000',
          resolution: '720p',
        },
      ],
      textQuote: null,
      mediaGeneration: {
        kind: 'video',
        modelId: 'runway',
        minPrompt: 1,
        maxPrompt: 1800,
        text: true,
        references: 1,
        aspectRatios: ['16:9'],
        specifications: [{ resolution: '720p', durations: [5, 10] }],
        cameraFixed: false,
        generateAudio: false,
      },
    }),
  });
  const request = new Request('https://client.example/api/playground/video-models?locale=en');
  const response = await GET(request);
  expect(response.status).toBe(200);
  expect(getPublishedModels).toHaveBeenCalledWith(
    'en',
    { task: 'video-generation', input: 'image', output: 'video', limit: 20 },
    { signal: request.signal },
  );
  expect(await response.json()).toMatchObject({
    models: [
      {
        model: { id: 'runway', slug: 'custom-cinema-model' },
        capabilities: { kind: 'video', modelId: 'runway', references: 1 },
        rates: [],
      },
    ],
  });
});
