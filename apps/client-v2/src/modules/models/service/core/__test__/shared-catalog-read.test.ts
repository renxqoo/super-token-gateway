import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { getPublicModelPricing, readModelCatalog } from '../../../server';

beforeEach(() => vi.stubEnv('ONEASTER_API_ORIGIN', 'https://core.example/prefix'));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

function response() {
  return Response.json({
    data: {
      model: {
        model_name: 'vendor/model',
        enable_groups: ['default'],
        supported_endpoint_types: ['openai'],
        pricing: { mode: 'ratio', model_ratio: 1, completion_ratio: 2 },
      },
      group_ratio: { default: 1 },
    },
  });
}

test('regression: model detail and directory price share one pending public Core read', async () => {
  const held = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => {
    await held.promise;
    return response();
  });
  vi.stubGlobal('fetch', fetcher);
  const detail = readModelCatalog('vendor/model');
  const pricing = getPublicModelPricing(['vendor/model']);
  await Promise.resolve();
  await Promise.resolve();
  try {
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally {
    held.resolve(response());
  }
  held.resolve(response());
  expect(await detail).toMatchObject({
    status: 'available',
    detail: { modelName: 'vendor/model', supportsChat: true },
  });
  expect(await pricing).toMatchObject({
    status: 'available',
    models: [
      { modelId: 'vendor/model', rows: [{ priceMicro: '1000000' }, { priceMicro: '2000000' }] },
    ],
  });
  fetcher.mockResolvedValue(response());
  expect(await readModelCatalog('vendor/model')).toMatchObject({ status: 'available' });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test('cancelling a model detail consumer preserves a concurrent directory price reader', async () => {
  const held = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => {
    await held.promise;
    return response();
  });
  vi.stubGlobal('fetch', fetcher);
  const controller = new AbortController();
  const detail = readModelCatalog('vendor/model', controller.signal);
  const pricing = getPublicModelPricing(['vendor/model']);
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  controller.abort();
  expect(await detail).toEqual({ status: 'unavailable' });
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(false);
  held.resolve(response());
  expect(await pricing).toMatchObject({ status: 'available' });
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
});
