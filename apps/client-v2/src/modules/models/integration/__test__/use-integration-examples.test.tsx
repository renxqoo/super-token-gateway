import { act, renderHook as renderHookBase, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { PublicIntegrationExamples } from '../../../../lib/content/contracts.generated';
import { integrationTarget } from '../model-integration-browser';
import { useIntegrationExamples } from '../use-integration-examples';
import { PublicQueryProvider } from '../../../../lib/query';
import type { RenderHookOptions } from '@testing-library/react';
function renderHook<Result, Props>(
  render: (props: Props) => Result,
  options?: RenderHookOptions<Props>,
) {
  return renderHookBase(render, { ...options, wrapper: PublicQueryProvider });
}
const selected = { exampleId: '10000000-0000-4000-8000-000000000001', recipeKey: 'core.http' };
const target = integrationTarget({ slug: 'model-a', locale: 'en' }, selected);
function examples(modelId = 'model/key'): PublicIntegrationExamples {
  return {
    modelId,
    ...selected,
    profileKey: 'core.chat',
    flowKey: 'chat.json',
    examples: [{ key: 'curl', language: 'cURL', code: 'Exact initial code', requirements: [] }],
    agentInstructions: 'Retain an intent',
    documentationUrl: null,
  };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
test('initial generated code uses only the example and recipe query keys and remains visible without refetching', () => {
  const initial = examples();
  const initialTarget = integrationTarget({ slug: 'model-a', locale: 'en' }, initial);
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetcher);
  expect(initialTarget).toBe(target);
  expect(new URL(initialTarget, 'https://app.test').searchParams.has('agentInstructions')).toBe(
    false,
  );
  const { result } = renderHook(() =>
    useIntegrationExamples({ target, modelId: initial.modelId, initial, initialTarget }),
  );
  expect(result.current.data?.examples[0]?.code).toBe('Exact initial code');
  expect(fetcher).not.toHaveBeenCalled();
});
test('a changed selection hides earlier code until the matching response arrives', async () => {
  const initial = examples();
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise);
  vi.stubGlobal('fetch', fetcher);
  const { result, rerender } = renderHook(
    ({ current }) =>
      useIntegrationExamples({
        target: current,
        modelId: initial.modelId,
        initial,
        initialTarget: target,
      }),
    { initialProps: { current: target } },
  );
  const nextTarget = integrationTarget(
    { slug: 'model-a', locale: 'en' },
    { ...selected, exampleId: '10000000-0000-4000-8000-000000000002' },
  );
  rerender({ current: nextTarget });
  expect(result.current.data).toBeNull();
  await act(async () => {
    pending.resolve(
      Response.json({
        ...initial,
        exampleId: '10000000-0000-4000-8000-000000000002',
        examples: [{ key: 'curl', language: 'cURL', code: 'New stream code', requirements: [] }],
      }),
    );
    await pending.promise;
  });
  await waitFor(() => expect(result.current.data?.examples[0]?.code).toBe('New stream code'));
});
test('unmount aborts the pending same-origin fetch and clears its deadline', async () => {
  vi.useFakeTimers();
  const scheduled = vi.spyOn(globalThis, 'setTimeout');
  const cleared = vi.spyOn(globalThis, 'clearTimeout');
  const fetcher = vi.fn<typeof fetch>().mockImplementation(() => new Promise(() => {}));
  vi.stubGlobal('fetch', fetcher);
  const { unmount } = renderHook(() =>
    useIntegrationExamples({ target, modelId: 'model/key', initial: null, initialTarget: null }),
  );
  const signal = fetcher.mock.calls[0][1]?.signal;
  expect(signal?.aborted).toBe(false);
  unmount();
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  const deadline = scheduled.mock.calls.findIndex(([, delay]) => delay === 5000);
  expect(deadline).toBeGreaterThanOrEqual(0);
  expect(cleared).toHaveBeenCalledWith(scheduled.mock.results[deadline].value);
  expect(vi.getTimerCount()).toBe(0);
  expect(fetcher.mock.calls[0][1]).toMatchObject({ cache: 'no-store', credentials: 'same-origin' });
});
test('a mismatched model or selection cannot replace the current code', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>().mockResolvedValue(Response.json(examples('different/model'))),
  );
  const { result } = renderHook(() =>
    useIntegrationExamples({ target, modelId: 'model/key', initial: null, initialTarget: null }),
  );
  await waitFor(() => expect(result.current.failure).toBe('unavailable'));
  expect(result.current.data).toBeNull();
});
test('deadline failure is explicit and retry uses the same selected target', async () => {
  vi.useFakeTimers();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValue(Response.json(examples()));
  vi.stubGlobal('fetch', fetcher);
  const { result } = renderHook(() =>
    useIntegrationExamples({ target, modelId: 'model/key', initial: null, initialTarget: null }),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5001);
  });
  expect(result.current.failure).toBe('unavailable');
  act(() => result.current.retry());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(result.current.data?.modelId).toBe('model/key');
  expect(fetcher).toHaveBeenNthCalledWith(2, target, expect.any(Object));
});
test('an unavailable selection does not request an invented endpoint', () => {
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetcher);
  const { result } = renderHook(() =>
    useIntegrationExamples({
      target: null,
      modelId: 'model/key',
      initial: null,
      initialTarget: null,
    }),
  );
  expect(result.current.data).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
});

test('returning to the initial scenario restores its code instead of remaining empty after a different response', async () => {
  const initial = examples();
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({
      ...initial,
      exampleId: '10000000-0000-4000-8000-000000000002',
      flowKey: 'chat.sse',
      examples: [{ key: 'curl', language: 'cURL', code: 'Stream code', requirements: [] }],
    }),
  );
  vi.stubGlobal('fetch', fetcher);
  const { result, rerender } = renderHook(
    ({ current }) =>
      useIntegrationExamples({
        target: current,
        modelId: initial.modelId,
        initial,
        initialTarget: target,
      }),
    { initialProps: { current: target } },
  );
  rerender({
    current: integrationTarget(
      { slug: 'model-a', locale: 'en' },
      { ...selected, exampleId: '10000000-0000-4000-8000-000000000002' },
    ),
  });
  await waitFor(() => expect(result.current.data?.examples[0]?.code).toBe('Stream code'));
  rerender({ current: target });
  expect(result.current.data?.examples[0]?.code).toBe('Exact initial code');
  expect(result.current.failure).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test.each(['exampleId', 'recipeKey'] as const)(
  'a wrong %s response never shows code for another selection',
  async (field) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ ...examples(), [field]: 'other' }));
    vi.stubGlobal('fetch', fetcher);
    const { result } = renderHook(() =>
      useIntegrationExamples({ target, modelId: 'model/key', initial: null, initialTarget: null }),
    );
    await waitFor(() => expect(result.current.failure).toBe('unavailable'));
    expect(result.current.data).toBeNull();
    expect(fetcher).toHaveBeenCalledOnce();
  },
);

test('a 404 selection stays empty until an explicit retry succeeds for the same target', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json(examples()));
  vi.stubGlobal('fetch', fetcher);
  const { result } = renderHook(() =>
    useIntegrationExamples({ target, modelId: 'model/key', initial: null, initialTarget: null }),
  );
  await waitFor(() => expect(result.current.failure).toBe('not-found'));
  expect(result.current.data).toBeNull();
  expect(fetcher).toHaveBeenCalledOnce();
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.data?.modelId).toBe('model/key'));
  expect(fetcher.mock.calls.map(([destination]) => destination)).toEqual([target, target]);
});

test('identical consumers share the selected read and a locale change aborts old code', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(Response.json(examples()));
  vi.stubGlobal('fetch', fetcher);
  const { result, rerender } = renderHook(
    ({ current }) => ({
      first: useIntegrationExamples({
        target: current,
        modelId: 'model/key',
        initial: null,
        initialTarget: null,
      }),
      second: useIntegrationExamples({
        target: current,
        modelId: 'model/key',
        initial: null,
        initialTarget: null,
      }),
    }),
    { initialProps: { current: target } },
  );
  expect(fetcher).toHaveBeenCalledOnce();
  const signal = fetcher.mock.calls[0][1]?.signal;
  const arabic = integrationTarget({ slug: 'model-a', locale: 'ar' }, selected);
  rerender({ current: arabic });
  expect(signal?.aborted).toBe(true);
  expect(result.current.first.data).toBeNull();
  pending.resolve(
    Response.json({
      ...examples(),
      examples: [{ key: 'curl', language: 'cURL', code: 'Old English code', requirements: [] }],
    }),
  );
  await waitFor(() =>
    expect(result.current.first.data?.examples[0]?.code).toBe('Exact initial code'),
  );
  expect(result.current.second.data?.examples[0]?.code).toBe('Exact initial code');
  expect(fetcher.mock.calls[1][0]).toBe(arabic);
  expect(fetcher).toHaveBeenCalledTimes(2);
});
