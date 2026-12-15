import { renderHookWithPlaygroundQuery as renderHook } from '../testing/query-provider';
import { act, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { StrictMode } from 'react';
import { useChatRequest } from '../use-chat-request';
import { createSubmission } from '../request-recovery';
import { operations } from '../contract';
import { parseChatSnapshot } from '../chat-history-schema';

const identity = { id: '42', issuer: 'https://core.example' };
const model = { id: 'demo/chat', name: 'Chat', slug: 'demo-chat', locale: 'en' };
const responseBody = `${[
  { type: 'start', messageId: 'assistant_original' },
  { type: 'text-start', id: 'text_original' },
  { type: 'text-delta', id: 'text_original', delta: 'Original recovered answer' },
  { type: 'text-end', id: 'text_original' },
  { type: 'finish', finishReason: 'stop' },
]
  .map((value) => `data: ${JSON.stringify(value)}\n\n`)
  .join('')}data: [DONE]\n\n`;
function uiResponse(complete = true) {
  return new Response(responseBody, {
    headers: {
      'Content-Type': 'text/event-stream',
      'X-OneAster-Recovery-Complete': String(complete),
      'x-vercel-ai-ui-message-stream': 'v1',
    },
  });
}
beforeEach(() => sessionStorage.clear());
afterEach(() => vi.unstubAllGlobals());

test('chat response loss recovers one original answer instead of purchasing a second reply', async () => {
  let posts = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn((url, init) => {
      if (init.method === 'POST') {
        posts++;
        return Promise.reject(new TypeError('Disconnected'));
      }
      if (String(url).includes('result=1')) return Promise.resolve(uiResponse());
      return Promise.resolve(
        Response.json({
          request_id: 'request_original',
          status: 'completed',
          result_available: true,
          response: { complete: true },
        }),
      );
    }),
  );
  const onFeedback = vi.fn();
  const { result } = renderHook(() =>
    useChatRequest(model, identity, { onResponse: vi.fn(), onFeedback }),
  );
  await act(() =>
    result.current.sendMessage(
      { text: 'Private original question' },
      { body: { settings: { maxOutputTokens: 256 } } },
    ),
  );
  await waitFor(() =>
    expect(result.current.messages.filter((message) => message.role === 'assistant')).toHaveLength(
      1,
    ),
  );
  expect(result.current.messages.at(-1)?.parts).toContainEqual(
    expect.objectContaining({ type: 'text', text: 'Original recovered answer' }),
  );
  expect(posts).toBe(1);
});

test('refresh restores a chat reply by request ID without persisting prompts or issuing a POST', async () => {
  const original = createSubmission(identity, {
    expectedModelId: model.id,
    operation: operations.chat,
    settings: { maxOutputTokens: 256 },
    messages: [{ role: 'user', content: 'Private original question' }],
  });
  expect(Object.values(sessionStorage).join('')).not.toContain('Private original question');
  let posts = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn((url, init) => {
      if (init.method === 'POST') posts++;
      if (String(url).includes('result=1')) return Promise.resolve(uiResponse());
      expect(String(url)).toContain(original.intentId);
      return Promise.resolve(
        Response.json({
          request_id: 'request_original',
          status: 'completed',
          result_available: true,
          response: { complete: true },
        }),
      );
    }),
  );
  const { result } = renderHook(() =>
    useChatRequest(model, identity, { onResponse: vi.fn(), onFeedback: vi.fn() }),
  );
  await waitFor(() => expect(result.current.detachedReply).toBeDefined());
  await waitFor(() => expect(result.current.recovering).toBe(false));
  expect(result.current.detachedReply?.id).toBe('request:request_original');
  expect(posts).toBe(0);
});

test('saved partial stream keeps its text and reports uncertainty without a new generation', async () => {
  createSubmission(identity, {
    expectedModelId: model.id,
    operation: operations.chat,
    settings: {},
    messages: [{ role: 'user', content: 'Private' }],
  });
  const onFeedback = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn((url) =>
      String(url).includes('result=1')
        ? Promise.resolve(uiResponse(false))
        : Promise.resolve(
            Response.json({
              request_id: 'request_original',
              status: 'interrupted',
              result_available: true,
              response: { complete: false },
            }),
          ),
    ),
  );
  const { result } = renderHook(() =>
    useChatRequest(model, identity, { onResponse: vi.fn(), onFeedback }),
  );
  await waitFor(() => expect(result.current.detachedReply).toBeDefined());
  await waitFor(() => expect(onFeedback).toHaveBeenCalled());
  expect(onFeedback).toHaveBeenLastCalledWith({ kind: 'status', message: 'uncertain' });
  expect(vi.mocked(fetch).mock.calls.every(([, init]) => init?.method !== 'POST')).toBe(true);
});

test('a new question after metadata-only refresh starts with its own user turn without inventing the lost original prompt', async () => {
  createSubmission(identity, {
    expectedModelId: model.id,
    operation: operations.chat,
    settings: {},
    messages: [{ role: 'user', content: 'Lost private original' }],
  });
  let generatedBody: unknown;
  vi.stubGlobal(
    'fetch',
    vi.fn((url, init) => {
      if (init.method === 'POST') {
        generatedBody = JSON.parse(init.body);
        return Promise.resolve(uiResponse());
      }
      if (String(url).includes('result=1')) return Promise.resolve(uiResponse());
      return Promise.resolve(
        Response.json({
          request_id: 'request_original',
          status: 'completed',
          result_available: true,
          response: { complete: true },
        }),
      );
    }),
  );
  const { result } = renderHook(() =>
    useChatRequest(model, identity, { onResponse: vi.fn(), onFeedback: vi.fn() }),
  );
  await waitFor(() => expect(result.current.detachedReply).toBeDefined());
  await waitFor(() => expect(result.current.recovering).toBe(false));
  await act(() =>
    result.current.sendMessage(
      { text: 'New explicit question' },
      { body: { settings: { maxOutputTokens: 256 } } },
    ),
  );
  expect(generatedBody).toMatchObject({
    messages: [{ role: 'user', content: 'New explicit question' }],
  });
});

test('a lost submission followed by a missing result leaves the question unfinished', async () => {
  const fetcher = vi.fn((_url: string, init?: RequestInit) =>
    init?.method === 'POST'
      ? Promise.reject(new TypeError('Original response lost'))
      : Promise.resolve(new Response(null, { status: 404 })),
  );
  vi.stubGlobal('fetch', fetcher);
  const onFeedback = vi.fn();
  const { result } = renderHook(() =>
    useChatRequest(model, identity, { onResponse: vi.fn(), onFeedback }),
  );
  await act(() => result.current.sendMessage({ text: 'Original question' }));
  expect(onFeedback).toHaveBeenLastCalledWith({ kind: 'status', message: 'notFound' });
  expect(result.current.pending?.unfinished).toBe(true);
  const [[, submission], [lookup]] = fetcher.mock.calls;
  expect(lookup).toContain(`intent=${new Headers(submission?.headers).get('Idempotency-Key')}`);
  expect(fetcher.mock.calls.map(([, init]) => init?.method ?? 'GET')).toEqual(['POST', 'GET']);
});

test('StrictMode refresh cleanup cannot consume the only metadata recovery attempt', async () => {
  createSubmission(identity, {
    expectedModelId: model.id,
    operation: operations.chat,
    settings: {},
    messages: [{ role: 'user', content: 'Stored question' }],
  });
  const requests: { method: string; url: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url, init) => {
      requests.push({ method: init?.method ?? 'GET', url: String(url) });
      if (String(url).includes('result=1')) return Promise.resolve(uiResponse());
      return Promise.resolve(
        Response.json({
          request_id: 'request_original',
          status: 'completed',
          result_available: true,
          response: { complete: true },
        }),
      );
    }),
  );
  const { result } = renderHook(
    () => useChatRequest(model, identity, { onResponse: vi.fn(), onFeedback: vi.fn() }),
    { wrapper: StrictMode },
  );
  await waitFor(() => expect(result.current.detachedReply).toBeDefined());
  await waitFor(() => expect(result.current.recovering).toBe(false));
  expect(result.current.detachedReply?.parts).toContainEqual(
    expect.objectContaining({ type: 'text', text: 'Original recovered answer' }),
  );
  expect(requests.every((request) => request.method === 'GET')).toBe(true);
  expect(requests.filter((request) => request.url.includes('intent='))).toHaveLength(2);
  expect(requests.filter((request) => request.url.includes('result=1'))).toHaveLength(1);
});

test.each(['unmount', 'account cleared'])(
  'a scheduled metadata restore cannot start after %s cleanup',
  async (cleanup) => {
    createSubmission(identity, {
      expectedModelId: model.id,
      operation: operations.chat,
      settings: {},
      messages: [{ role: 'user', content: 'Stored private question' }],
    });
    const fetcher = vi.fn(() => Promise.resolve(new Response(null, { status: 404 })));
    vi.stubGlobal('fetch', fetcher);
    const initialProps: { owner: typeof identity | null } = { owner: identity };
    const { unmount, rerender } = renderHook(
      ({ owner }) => useChatRequest(model, owner, { onResponse: vi.fn(), onFeedback: vi.fn() }),
      { initialProps },
    );
    if (cleanup === 'unmount') unmount();
    else rerender({ owner: null });
    await act(async () => {});
    expect(fetcher).not.toHaveBeenCalled();
  },
);

test.each([true, false])(
  'a restored legacy request with request ID=%s cannot resend a discarded body when recovery finds no result',
  async (hasRequestId) => {
    const original = createSubmission(identity, {
      expectedModelId: model.id,
      operation: operations.chat,
      settings: { maxOutputTokens: 256 },
      messages: [{ role: 'user', content: 'Original saved question' }],
    });
    if (hasRequestId) original.requestId = 'saved_request';
    const snapshot = parseChatSnapshot(
      {
        schemaVersion: 1,
        revision: 1,
        conversationId: crypto.randomUUID(),
        draft: '',
        settings: {
          maxOutputTokens: '256',
          temperature: '',
          reasoningEffort: '',
          systemPrompt: '',
        },
        messages: [
          {
            id: 'saved_user',
            role: 'user',
            parts: [{ type: 'text', text: 'Original saved question' }],
          },
        ],
        pending: { original, userMessageId: 'saved_user', unfinished: true },
      },
      model.id,
    );
    expect(snapshot).not.toBeNull();
    const requests: { url: string; method: string | undefined }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url, init) => {
        requests.push({ url: String(url), method: init?.method });
        return Promise.resolve(new Response(null, { status: 404 }));
      }),
    );
    const onFeedback = vi.fn();
    const { result } = renderHook(() =>
      useChatRequest(model, identity, { onResponse: vi.fn(), onFeedback, snapshot }),
    );
    await waitFor(() => expect(onFeedback).toHaveBeenCalled());
    expect(onFeedback).toHaveBeenLastCalledWith({ kind: 'status', message: 'notFound' });
    await waitFor(() => expect(result.current.recovering).toBe(false));
    expect(requests).toHaveLength(1);
    expect(requests[0].method ?? 'GET').toBe('GET');
    expect(requests[0].url).toContain(
      hasRequestId ? 'request=saved_request' : `intent=${original.intentId}`,
    );
    expect(result.current.messages[0].parts).toEqual([
      { type: 'text', text: 'Original saved question' },
    ]);
  },
);

test('chat preflight failure shows its own error without looking up an unsent original', async () => {
  const fetcher = vi.fn((_url: string, init?: RequestInit) =>
    Promise.resolve(
      init?.method === 'POST'
        ? Response.json(
            { ok: false },
            { status: 503, headers: { 'X-OneAster-Playground-Error': 'preflight' } },
          )
        : new Response(null, { status: 404 }),
    ),
  );
  vi.stubGlobal('fetch', fetcher);
  const onResponse = vi.fn();
  const { result } = renderHook(() =>
    useChatRequest(model, identity, { onResponse, onFeedback: vi.fn() }),
  );
  await act(() => result.current.sendMessage({ text: 'Question while CMS is down' }));
  expect(onResponse.mock.calls[0]?.[0].headers.get('X-OneAster-Playground-Error')).toBe(
    'preflight',
  );
  expect(fetcher.mock.calls.some(([, init]) => init?.method !== 'POST')).toBe(false);
  expect(result.current.pending).toBeUndefined();
  expect(result.current.requests).toHaveLength(0);
  expect(Object.values(sessionStorage)).toEqual([]);
});

test('a lost POST and unavailable original lookup keeps uncertainty without a discarded wallet read', async () => {
  const fetcher = vi.fn((_url: string) => Promise.reject(new TypeError('Failed to fetch')));
  vi.stubGlobal('fetch', fetcher);
  const onFeedback = vi.fn();
  const { result } = renderHook(() =>
    useChatRequest(model, identity, { onResponse: vi.fn(), onFeedback }),
  );
  await act(() => result.current.sendMessage({ text: 'Accepted before connection loss' }));
  expect(onFeedback).toHaveBeenLastCalledWith({ kind: 'status', message: 'uncertain' });
  expect(fetcher.mock.calls.some(([url]) => url.includes('wallet=1'))).toBe(false);
  expect(result.current.pending?.unfinished).toBe(true);
});
