import {
  showcasePreparationFixture as fixture,
  showcaseReferenceResponse as imageResponse,
} from '../testing/showcase-preparation-fixture';
import { createQueryClient, disposeQueryClient, PublicQueryProvider } from '../../../lib/query';
import { createHash } from 'node:crypto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { prepareShowcase } from '../showcase-manifest';
import { useCreationDraft } from '../use-creation-draft';
import { useMediaDraftCancellation } from '../media-draft';
import { isRecord } from '../../../lib/validation';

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
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (isRecord(value))
    return Object.fromEntries(
      Object.keys(value)
        .toSorted()
        .map((key) => [key, canonical(value[key])]),
    );
  return value;
}
test('at most two original references prepare concurrently and out-of-order downloads preserve recipe order', async () => {
  const data = fixture();
  const { recipe } = data.item;
  if (recipe?.operation !== 'image.edit') throw new Error('Missing edit recipe');
  const [original] = recipe.references;
  recipe.references = [1, 2, 3].map((n) => ({
    ...original,
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  }));
  const references = recipe.references.map((ref) => {
    const asset = data.item.assets[ref.media];
    return {
      role: ref.role,
      mediaDocumentId: asset.mediaDocumentId,
      digest: asset.digest,
      mimeType: asset.mimeType,
    };
  });
  data.item.recipeHash = createHash('sha256')
    .update(
      JSON.stringify(
        canonical({
          modelId: data.model.id,
          operation: recipe.operation,
          prompt: recipe.prompt,
          settings: recipe.settings,
          references,
        }),
      ),
    )
    .digest('hex');
  const pending: ReturnType<typeof Promise.withResolvers<Response>>[] = [];
  let active = 0;
  let maximum = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      if (url.startsWith('/api/creation/showcase?')) return Promise.resolve(data.manifest());
      active++;
      maximum = Math.max(maximum, active);
      const request = Promise.withResolvers<Response>();
      pending.push(request);
      return request.promise.finally(() => active--);
    }),
  );
  const preparing = prepareShowcase(data.model, data.item, {
    signal: new AbortController().signal,
    queryClient: queryClient(),
  });
  await waitFor(() => expect(pending).toHaveLength(2));
  pending[1].resolve(imageResponse());
  await waitFor(() => expect(pending).toHaveLength(3));
  pending[2].resolve(imageResponse());
  pending[0].resolve(imageResponse());
  const prepared = await preparing;
  expect(maximum).toBe(2);
  expect(prepared.files.map((file) => file.name)).toEqual(
    recipe.references.map((ref) => `${ref.id}.png`),
  );
  expect(prepared.recipe.prompt).toBe('  A silver portrait\n银色肖像  ');
  expect(vi.mocked(fetch).mock.calls.every(([, options]) => options?.method !== 'POST')).toBe(true);
});
test.each(['edit', 'close', 'unmount'] as const)(
  'late preparation after %s cannot mutate a draft or create Undo',
  async (action) => {
    const data = fixture();
    const pending = Promise.withResolvers<Response>();
    const applied = vi.fn();
    const setPrompt = vi.fn();
    let signal: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (url.startsWith('/api/creation/showcase?')) return Promise.resolve(data.manifest());
        signal = init?.signal ?? undefined;
        return pending.promise;
      }),
    );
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
    let preparing: Promise<boolean> | undefined;
    act(() => {
      preparing = view.result.current.apply({
        key: data.item.key,
        title: data.item.title,
        prompt: '',
        showcase: data.item,
      });
    });
    await waitFor(() => expect(signal).toBeDefined());
    act(() => {
      if (action === 'unmount') view.unmount();
      else if (action === 'close') view.result.current.cancel();
      else view.result.current.edit();
    });
    expect(signal?.aborted).toBe(true);
    pending.resolve(imageResponse());
    await act(async () => {
      await preparing;
    });
    expect(applied).not.toHaveBeenCalled();
    expect(setPrompt).not.toHaveBeenCalled();
    if (action !== 'unmount') expect(view.result.current.undo).toBeUndefined();
  },
);
test('a digest mismatch rejects all prepared files without exposing a partial next draft', async () => {
  const data = fixture();
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) =>
      Promise.resolve(
        url.startsWith('/api/creation/showcase?')
          ? data.manifest()
          : new Response('wrong bytes', { headers: { 'Content-Type': 'image/png' } }),
      ),
    ),
  );
  await expect(
    prepareShowcase(data.model, data.item, {
      signal: new AbortController().signal,
      queryClient: queryClient(),
    }),
  ).rejects.toMatchObject({ code: 'referenceFailed' });
});

test('cancellation settles preparation even while a browser decoder is pending and closes its late bitmap', async () => {
  const data = fixture();
  const bitmap = Promise.withResolvers<{ width: number; height: number; close: () => void }>();
  const close = vi.fn();
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(() => bitmap.promise),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) =>
      Promise.resolve(
        url.startsWith('/api/creation/showcase?') ? data.manifest() : imageResponse(),
      ),
    ),
  );
  const controller = new AbortController();
  const pending = prepareShowcase(data.model, data.item, {
    signal: controller.signal,
    queryClient: queryClient(),
  });
  const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await waitFor(() => expect(createImageBitmap).toHaveBeenCalledOnce());
  controller.abort();
  await rejected;
  bitmap.resolve({ width: 16, height: 12, close });
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
});
