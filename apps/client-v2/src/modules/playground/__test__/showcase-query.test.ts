import { QueryObserver } from '@tanstack/react-query';
import { createQueryClient, disposeQueryClient } from '../../../lib/query';
import { waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { prepareShowcase } from '../showcase-manifest';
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

test('same-key preparations share manifest HTTP and cancelling one preserves the other consumer', async () => {
  const data = fixture();
  const client = queryClient();
  const pending = Promise.withResolvers<Response>();
  const requests: AbortSignal[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init: RequestInit) => {
      if (url.startsWith('/api/creation/showcase?')) {
        if (!init.signal) throw new Error('Expected a read signal');
        requests.push(init.signal);
        return pending.promise;
      }
      return Promise.resolve(imageResponse());
    }),
  );
  const first = new AbortController();
  const firstResult = prepareShowcase(data.model, data.item, {
    signal: first.signal,
    queryClient: client,
  });
  const cancelled = expect(firstResult).rejects.toMatchObject({ name: 'AbortError' });
  const secondResult = prepareShowcase(data.model, data.item, {
    signal: new AbortController().signal,
    queryClient: client,
  });
  expect.soft(requests).toHaveLength(1);
  first.abort();
  await cancelled;
  expect.soft(requests[0].aborted).toBe(false);
  pending.resolve(data.manifest());
  const prepared = await secondResult;
  expect(prepared.files).toHaveLength(1);
  expect(prepared.recipe.prompt).toBe('  A silver portrait\n银色肖像  ');
});

test('cancelling the last manifest consumer aborts shared HTTP and late JSON cannot enter Query', async () => {
  const data = fixture();
  const client = queryClient();
  const pending = Promise.withResolvers<Response>();
  const requests: AbortSignal[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: string, init: RequestInit) => {
      if (!init.signal) throw new Error('Expected a read signal');
      requests.push(init.signal);
      return pending.promise;
    }),
  );
  const controllers = [new AbortController(), new AbortController()];
  const results = controllers.map((controller) =>
    prepareShowcase(data.model, data.item, { signal: controller.signal, queryClient: client }),
  );
  const cancelled = results.map((result) =>
    expect(result).rejects.toMatchObject({ name: 'AbortError' }),
  );
  expect.soft(requests).toHaveLength(1);
  controllers[0].abort();
  await cancelled[0];
  expect.soft(requests[0].aborted).toBe(false);
  controllers[1].abort();
  await cancelled[1];
  expect(requests[0].aborted).toBe(true);
  pending.resolve(data.manifest());
  await waitFor(() => expect(client.getQueryCache().getAll()).toHaveLength(0));
  expect(createImageBitmap).not.toHaveBeenCalled();
});

test('each explicit preparation reads current manifest even with future-dated fresh cached metadata and never caches Files', async () => {
  const data = fixture();
  const client = queryClient();
  let reads = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      if (url.startsWith('/api/creation/showcase?')) {
        reads++;
        return Promise.resolve(reads === 1 ? data.manifest() : new Response(null, { status: 409 }));
      }
      return Promise.resolve(imageResponse());
    }),
  );
  const cached: unknown[] = [];
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.query.state.data !== undefined) cached.push(event.query.state.data);
  });
  let observer: QueryObserver | undefined;
  let unsubscribeObserver: (() => void) | undefined;
  const retain = client.getQueryCache().subscribe((event) => {
    if (event.type === 'added' && !observer) {
      observer = new QueryObserver(client, {
        queryKey: event.query.queryKey,
        enabled: false,
        gcTime: 0,
      });
      unsubscribeObserver = observer.subscribe(() => {});
    }
  });
  try {
    const prepared = await prepareShowcase(data.model, data.item, {
      signal: new AbortController().signal,
      queryClient: client,
    });
    expect(prepared.files[0]).toBeInstanceOf(File);
    const [query] = client.getQueryCache().getAll();
    expect(query).toBeDefined();
    client.setQueryDefaults(query.queryKey, { staleTime: Infinity });
    client.setQueryData(query.queryKey, query.state.data, { updatedAt: Date.now() + 600000 });
    await expect(
      prepareShowcase(data.model, data.item, {
        signal: new AbortController().signal,
        queryClient: client,
      }),
    ).rejects.toMatchObject({ code: 'showcaseChanged' });
    expect(reads).toBe(2);
    expect(cached.length).toBeGreaterThan(0);
    expect(cached.some(containsBinary)).toBe(false);
    expect(client.getMutationCache().getAll()).toHaveLength(0);
  } finally {
    unsubscribe();
    retain();
    unsubscribeObserver?.();
    observer?.destroy();
  }
  await waitFor(() => expect(client.getQueryCache().getAll()).toHaveLength(0));
});

function containsBinary(value: unknown): boolean {
  if (value instanceof Blob || value instanceof ArrayBuffer || ArrayBuffer.isView(value))
    return true;
  return !!value && typeof value === 'object' && Object.values(value).some(containsBinary);
}

test.each(['locale', 'id', 'slug', 'documentId', 'versionId', 'showcaseId', 'recipeHash'] as const)(
  'overlapping preparation with a different %s cannot join the first metadata request',
  async (field) => {
    const first = fixture();
    const second = fixture();
    const client = queryClient();
    if (field === 'showcaseId') second.item.id = '00000000-0000-4000-8000-000000000009';
    else if (field === 'recipeHash') second.item.recipeHash = '0'.repeat(64);
    else second.model[field] = field === 'locale' ? 'fr' : '00000000-0000-4000-8000-000000000009';
    const signals: AbortSignal[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init: RequestInit) => {
        if (!init.signal) throw new Error('Expected a read signal');
        signals.push(init.signal);
        return new Promise<Response>(() => {});
      }),
    );
    const controllers = [new AbortController(), new AbortController()];
    const results = [first, second].map((data, index) =>
      prepareShowcase(data.model, data.item, {
        signal: controllers[index].signal,
        queryClient: client,
      }),
    );
    const settled = Promise.allSettled(results);
    expect.soft(signals).toHaveLength(2);
    controllers.forEach((controller) => controller.abort());
    expect((await settled).every((result) => result.status === 'rejected')).toBe(true);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  },
);
