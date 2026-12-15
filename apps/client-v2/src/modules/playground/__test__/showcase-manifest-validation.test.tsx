import { showcaseModelViewFixture } from '../../models/testing';
import { createQueryClient, disposeQueryClient, PublicQueryProvider } from '../../../lib/query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { prepareShowcase } from '../showcase-manifest';
import { useCreationDraft } from '../use-creation-draft';
import { useMediaDraftCancellation } from '../media-draft';
import {
  showcasePreparationFixture as fixture,
  showcaseReferenceResponse as imageResponse,
} from '../testing/showcase-preparation-fixture';

vi.mock('../../../lib/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
const clients: ReturnType<typeof createQueryClient>[] = [];
function queryClient() {
  const client = createQueryClient();
  clients.push(client);
  return client;
}
beforeEach(() => {
  vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'https://cms.example');
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(() => Promise.resolve({ width: 16, height: 12, close: vi.fn() })),
  );
});
afterEach(() => {
  clients.splice(0).forEach(disposeQueryClient);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test.each([
  'json',
  'schema',
  'document',
  'version',
  'model',
  'showcase',
  'recipeHash',
  'hash',
  'binding',
  'size',
] as const)(
  'invalid manifest %s cannot enter Query or begin reference preparation',
  async (fault) => {
    const data = fixture();
    const client = queryClient();
    const original = await data.manifest().json();
    if (fault === 'schema') original.rates = [{ unit: 'image', priceMicro: 'bad' }];
    if (fault === 'document') original.modelDocumentId = '00000000-0000-4000-8000-000000000009';
    if (fault === 'version') original.modelVersionId = '00000000-0000-4000-8000-000000000009';
    if (fault === 'model') original.modelId = 'other-model';
    if (fault === 'showcase') original.showcase.id = '00000000-0000-4000-8000-000000000009';
    if (fault === 'recipeHash') original.showcase.recipeHash = '0'.repeat(64);
    if (fault === 'hash') original.showcase.recipe.prompt = 'Tampered prompt';
    if (fault === 'binding')
      original.media[original.showcase.recipe.references[0].media].bindingId =
        '00000000-0000-4000-8000-000000000009';
    let response;
    if (fault === 'json') response = new Response('{');
    else if (fault === 'size') response = new Response(' '.repeat(256 * 1024 + 1));
    else response = Response.json(original);
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(response)),
    );
    const delivered: unknown[] = [];
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (event.query.state.data !== undefined) delivered.push(event.query.state.data);
    });
    await expect(
      prepareShowcase(data.model, data.item, {
        signal: new AbortController().signal,
        queryClient: client,
      }),
    ).rejects.toMatchObject({
      code: ['document', 'version', 'model', 'showcase', 'recipeHash'].includes(fault)
        ? 'showcaseChanged'
        : 'referenceFailed',
    });
    expect(fetch).toHaveBeenCalledOnce();
    expect(createImageBitmap).not.toHaveBeenCalled();
    expect(delivered).toHaveLength(0);
    unsubscribe();
  },
);

test.each([
  'blob:https://cms.example/00000000-0000-4000-8000-000000000001',
  'https://user:credential@cms.example/image.png',
  'https://cms.example/image.png#private',
])('non-public manifest media URL %s cannot enter Query or prepare a File', async (url) => {
  const data = fixture();
  const client = queryClient();
  const manifest = await data.manifest().json();
  manifest.media[manifest.showcase.recipe.references[0].media].url = url;
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string) =>
      Promise.resolve(
        path.startsWith('/api/creation/showcase?') ? Response.json(manifest) : imageResponse(),
      ),
    ),
  );
  const cached: unknown[] = [];
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.query.state.data !== undefined) cached.push(event.query.state.data);
  });
  await expect(
    prepareShowcase(data.model, data.item, {
      signal: new AbortController().signal,
      queryClient: client,
    }),
  ).rejects.toMatchObject({ code: 'referenceFailed' });
  expect(cached).toHaveLength(0);
  expect(fetch).toHaveBeenCalledOnce();
  expect(createImageBitmap).not.toHaveBeenCalled();
  unsubscribe();
});

test('the whole preparation still stops at 30 seconds when reference IO ignores cancellation', async () => {
  vi.useFakeTimers();
  const data = fixture();
  let referenceSignal: AbortSignal | undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init: RequestInit) => {
      if (url.startsWith('/api/creation/showcase?')) return Promise.resolve(data.manifest());
      referenceSignal = init.signal ?? undefined;
      return new Promise<Response>(() => {});
    }),
  );
  const started = Date.now();
  const pending = prepareShowcase(data.model, data.item, {
    signal: new AbortController().signal,
    queryClient: queryClient(),
  });
  const rejected = expect(pending).rejects.toMatchObject({ code: 'referenceFailed' });
  await vi.waitUntil(() => referenceSignal !== undefined, { interval: 1 });
  await vi.advanceTimersByTimeAsync(29999 - (Date.now() - started));
  expect(referenceSignal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await rejected;
  expect(referenceSignal?.aborted).toBe(true);
});

test('manifest HTTP has a 15 second budget and cancellation never caches a late validated result', async () => {
  vi.useFakeTimers();
  const data = fixture();
  const client = queryClient();
  const response = Promise.withResolvers<Response>();
  let signal: AbortSignal | undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: string, init: RequestInit) => {
      signal = init.signal ?? undefined;
      return response.promise;
    }),
  );
  const pending = prepareShowcase(data.model, data.item, {
    signal: new AbortController().signal,
    queryClient: client,
  });
  const rejected = expect(pending).rejects.toMatchObject({ code: 'referenceFailed' });
  await vi.advanceTimersByTimeAsync(14999);
  expect(signal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await rejected;
  expect(signal?.aborted).toBe(true);
  response.resolve(data.manifest());
  await vi.runOnlyPendingTimersAsync();
  expect(fetch).toHaveBeenCalledOnce();
  expect(client.getQueryCache().getAll()).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
});

test.each(['hash', 'digest'] as const)(
  '%s failure cannot commit a partial draft or create Undo',
  async (failure) => {
    const data = fixture();
    const original = await data.manifest().json();
    if (failure === 'hash') original.showcase.recipe.prompt = 'Tampered';
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve(
          url.startsWith('/api/creation/showcase?')
            ? Response.json(original)
            : new Response('wrong bytes', { headers: { 'Content-Type': 'image/png' } }),
        ),
      ),
    );
    const applied = vi.fn();
    const setPrompt = vi.fn();
    const view = renderHook(
      () => {
        const cancel = useMediaDraftCancellation(() => {});
        return useCreationDraft({
          model: data.model,
          kind: 'image',
          enabled: true,
          identity: null,
          prompt: 'Keep original',
          setPrompt,
          setPreset: vi.fn(),
          skipped: false,
          setSkipped: vi.fn(),
          input: { current: null },
          cancel,
          onPrepared: applied,
        });
      },
      { wrapper: PublicQueryProvider },
    );
    await act(async () => {
      expect(
        await view.result.current.apply({
          key: data.item.key,
          title: data.item.title,
          prompt: '',
          showcase: data.item,
        }),
      ).toBe(false);
    });
    expect(applied).not.toHaveBeenCalled();
    expect(setPrompt).not.toHaveBeenCalled();
    expect(view.result.current.undo).toBeUndefined();
    expect(view.result.current.applyError).toBe('referenceFailed');
  },
);

test('a valid video template survives a catalog declaration of 50 references without asking for uploads', async () => {
  const published = showcaseModelViewFixture('videoText');
  const [item] = published.showcase;
  const { assets, ...showcase } = item;
  const model = {
    id: published.modelId,
    documentId: published.id,
    versionId: published.revision,
    slug: published.slug,
    name: published.name,
    locale: 'en',
  };
  const manifest = {
    modelId: model.id,
    modelDocumentId: model.documentId,
    modelVersionId: model.versionId,
    media: assets,
    showcase,
    rates: [],
    availability: { state: 'ready', reason: null },
    capabilities: {
      kind: 'video',
      modelId: model.id,
      text: true,
      references: 50,
      minPrompt: 0,
      maxPrompt: 20000,
      specifications: [{ resolution: '720p', durations: [5, 10] }],
      aspectRatios: [],
      supportsLastFrame: true,
      cameraFixed: false,
      generateAudio: true,
    },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(Response.json(manifest))),
  );
  const prepared = await prepareShowcase(model, item, {
    signal: new AbortController().signal,
    queryClient: queryClient(),
  });
  expect(prepared.recipe.operation).toBe('video.text-to-video');
  expect(prepared.files).toHaveLength(0);
  expect(prepared.recipe.settings).toMatchObject({ resolution: '720p', durationSeconds: 5 });
});
