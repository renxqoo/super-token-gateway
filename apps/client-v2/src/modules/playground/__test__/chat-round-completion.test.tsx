import { renderHookWithPlaygroundQuery as renderHook } from '../testing/query-provider';
import { act, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useChatRequest } from '../use-chat-request';
import type { ChatSnapshot, PendingChat } from '../chat-history';
import { createSubmission } from '../request-recovery';
import { operations } from '../contract';
import { messageText } from '../chat-window';

const identity = { id: '42', issuer: 'https://core.example' };
const model = { id: 'published/chat', name: 'Chat', slug: 'chat', locale: 'en' };

function completedSnapshot(): ChatSnapshot {
  return {
    conversationId: crypto.randomUUID(),
    draft: '',
    settings: { maxOutputTokens: '256', temperature: '', reasoningEffort: '', systemPrompt: '' },
    messages: Array.from({ length: 20 }, (_, index) => [
      {
        id: `u${index + 1}`,
        role: 'user' as const,
        parts: [{ type: 'text' as const, text: `Question(${index + 1})` }],
      },
      {
        id: `a${index + 1}`,
        role: 'assistant' as const,
        parts: [{ type: 'text' as const, text: `Answer(${index + 1})` }],
      },
    ]).flat(),
    requests: Array.from({ length: 20 }, (_, index) => ({
      original: {
        intentId: crypto.randomUUID(),
        model: model.id,
        path: '/pg/chat/completions',
        createdAt: index,
      },
      userMessageId: `u${index + 1}`,
      unfinished: false,
    })),
  };
}
function event(value: unknown) {
  return new TextEncoder().encode(`data: ${JSON.stringify(value)}\n\n`);
}
function startReply(controller: ReadableStreamDefaultController<Uint8Array>, text: string) {
  for (const chunk of [
    { type: 'start', messageId: crypto.randomUUID() },
    { type: 'text-start', id: 'reply' },
    { type: 'text-delta', id: 'reply', delta: text },
  ])
    controller.enqueue(event(chunk));
}
function reply(finishReason: string | undefined, text: string) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      startReply(controller, text);
      if (finishReason === 'disconnect') {
        controller.close();
        return;
      }
      controller.enqueue(event({ type: 'text-end', id: 'reply' }));
      controller.enqueue(event({ type: 'finish', finishReason }));
      controller.close();
    },
  });
}
function response(stream: ReadableStream<Uint8Array>) {
  return new Response(stream, {
    headers: { 'Content-Type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
  });
}
beforeEach(() => sessionStorage.clear());
afterEach(() => vi.unstubAllGlobals());

test('stopping a partial 21st reply then asking again keeps 20 complete turns and excludes the stopped turn from input', async () => {
  const submissions: { messages: { role: string; content: string }[] }[] = [];
  const fetcher = vi.fn((_url, init) => {
    if (init?.method !== 'POST') return Promise.resolve(new Response(null, { status: 404 }));
    submissions.push(JSON.parse(init.body));
    if (!submissions.at(-1)?.messages.at(-1)?.content.startsWith('Stopped'))
      return Promise.resolve(response(reply('stop', 'New complete answer')));
    return Promise.resolve(
      response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            startReply(controller, 'Stopped partial answer');
          },
        }),
      ),
    );
  });
  vi.stubGlobal('fetch', fetcher);
  const snapshot = completedSnapshot();
  const { result } = renderHook(() =>
    useChatRequest(model, identity, {
      onResponse: vi.fn(),
      onFeedback: vi.fn(),
      snapshot,
    }),
  );
  for (let index = 1; index <= 3; index++) {
    let sending: Promise<void>;
    act(() => {
      sending = result.current.sendMessage({ text: `Stopped question ${index}` });
    });
    await waitFor(() =>
      expect(result.current.messages.at(-1)?.parts).toContainEqual(
        expect.objectContaining({ type: 'text', text: 'Stopped partial answer' }),
      ),
    );
    await act(async () => {
      result.current.stop();
      await sending;
    });
    expect(result.current.messages).toHaveLength(42);
    expect(result.current.messages[0].id).toBe('u1');
    expect(result.current.pending?.unfinished).toBe(true);
    expect(result.current.requests).toHaveLength(21);
    expect(result.current.requests.filter((request) => !request.unfinished)).toHaveLength(20);
  }
  await act(() => result.current.sendMessage({ text: 'New question' }));
  await waitFor(() => expect(result.current.pending?.unfinished).toBe(false));
  expect(submissions[3].messages).toHaveLength(39);
  expect(submissions[3].messages[0]).toEqual({ role: 'user' as const, content: 'Question(2)' });
  expect(submissions[3].messages.at(-1)).toEqual({
    role: 'user' as const,
    content: 'New question',
  });
  expect(JSON.stringify(submissions[3])).not.toContain('Stopped');
  expect(result.current.messages).toHaveLength(40);
  expect(result.current.messages[0].id).toBe('u2');
  expect(result.current.messages.map(messageText)).not.toContain('Stopped partial answer');
  expect(result.current.requests.filter((request) => !request.unfinished)).toHaveLength(20);
});

test.each(['unknown', 'other', 'error', 'empty', 'missing', 'disconnect', 'failure'])(
  '%s termination cannot promote an unfinished reply into a complete round',
  async (kind) => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_url, init) => {
        if (init?.method !== 'POST') return Promise.resolve(new Response(null, { status: 404 }));
        if (kind === 'failure') return Promise.resolve(new Response(null, { status: 502 }));
        const finishReason = kind === 'empty' ? 'stop' : kind;
        return Promise.resolve(
          response(
            reply(
              kind === 'missing' ? undefined : finishReason,
              kind === 'empty' ? '   ' : 'Incomplete',
            ),
          ),
        );
      }),
    );
    const snapshot = completedSnapshot();
    const { result } = renderHook(() =>
      useChatRequest(model, identity, {
        onResponse: vi.fn(),
        onFeedback: vi.fn(),
        snapshot,
      }),
    );
    await act(() => result.current.sendMessage({ text: 'Unfinished question' }));
    await waitFor(() => expect(result.current.recovering).toBe(false));
    expect(result.current.pending?.unfinished).toBe(true);
    expect(result.current.messages[0].id).toBe('u1');
    expect(result.current.messages).toHaveLength(kind === 'failure' ? 41 : 42);
    expect(result.current.requests.filter((request) => !request.unfinished)).toHaveLength(20);
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(
      1,
    );
  },
);

test('an empty recovered reply cannot mark the stopped partial complete or replace its visible text', async () => {
  const snapshot = completedSnapshot();
  const pending = {
    original: {
      intentId: crypto.randomUUID(),
      requestId: 'original_request',
      model: model.id,
      path: '/pg/chat/completions' as const,
      createdAt: 100,
    },
    userMessageId: 'stopped',
    unfinished: true,
  };
  snapshot.pending = pending;
  snapshot.requests?.push(pending);
  snapshot.messages.push(
    { id: 'stopped', role: 'user', parts: [{ type: 'text', text: 'Stopped question' }] },
    { id: 'partial', role: 'assistant', parts: [{ type: 'text', text: 'Visible partial' }] },
  );
  vi.stubGlobal(
    'fetch',
    vi.fn((url) => {
      if (String(url).includes('result=1')) return Promise.resolve(response(reply('stop', '   ')));
      return Promise.resolve(
        Response.json({
          request_id: 'original_request',
          status: 'completed',
          result_available: true,
          response: { complete: true },
        }),
      );
    }),
  );
  const onFeedback = vi.fn();
  const { result } = renderHook(() =>
    useChatRequest(model, identity, { onResponse: vi.fn(), onFeedback, snapshot }),
  );
  await waitFor(() =>
    expect(onFeedback).toHaveBeenCalledWith({ kind: 'status', message: 'uncertain' }),
  );
  expect(result.current.pending?.unfinished).toBe(true);
  expect(result.current.messages).toHaveLength(42);
  expect(result.current.messages[0].id).toBe('u1');
  expect(result.current.messages.at(-1)?.parts).toEqual([
    { type: 'text', text: 'Visible partial' },
  ]);
  expect(vi.mocked(fetch).mock.calls.every(([, init]) => init?.method !== 'POST')).toBe(true);
});

test('a separate request with uncertain status clears the previous explicit Core stream error', async () => {
  let posts = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: string, init?: RequestInit) => {
      if (init?.method !== 'POST')
        return Promise.resolve(Response.json({ status: 'interrupted', result_available: false }));
      if (posts++ > 0) return Promise.reject(new TypeError('Connection lost'));
      return Promise.resolve(
        response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              startReply(controller, 'Partial text from Core');
              controller.enqueue(event({ type: 'error', errorText: 'playground_core_error' }));
              controller.close();
            },
          }),
        ),
      );
    }),
  );
  const onFeedback = vi.fn();
  const { result } = renderHook(() =>
    useChatRequest(model, identity, { onFeedback, onResponse: vi.fn() }),
  );
  await act(() => result.current.sendMessage({ text: 'Original question' }));
  expect(onFeedback).toHaveBeenLastCalledWith({ kind: 'error', message: 'failed' });
  expect(result.current.messages.map(messageText).at(-1)).toBe('Partial text from Core');
  expect(posts).toBe(1);
  await act(() => result.current.sendMessage({ text: 'New question' }));
  expect(onFeedback).toHaveBeenLastCalledWith({ kind: 'status', message: 'uncertain' });
  expect(posts).toBe(2);
});

test('restoration looks up the latest retained intent when the saved conversation still has an older pending turn', async () => {
  const saved = completedSnapshot();
  const previous = saved.requests?.at(-1);
  if (!previous) throw new Error('Missing previous request');
  const pending: PendingChat = {
    ...previous,
    original: { ...previous.original, requestId: 'previous_request' },
    unfinished: true,
  };
  saved.pending = pending;
  saved.requests = [...(saved.requests?.slice(0, -1) ?? []), pending];
  const latest = createSubmission(identity, {
    expectedModelId: model.id,
    operation: operations.chat,
    settings: {},
  });
  const reads: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      reads.push(url);
      return Promise.resolve(
        Response.json({
          status: 'failed',
          result_available: false,
        }),
      );
    }),
  );
  const onFeedback = vi.fn();
  const { result } = renderHook(() =>
    useChatRequest(model, identity, { snapshot: saved, onResponse: vi.fn(), onFeedback }),
  );
  await waitFor(() =>
    expect(onFeedback).toHaveBeenLastCalledWith({ kind: 'error', message: 'failed' }),
  );
  expect(reads).toHaveLength(1);
  expect(reads[0]).toContain(`intent=${latest.intentId}`);
  expect(result.current.pending).toEqual(pending);
});
