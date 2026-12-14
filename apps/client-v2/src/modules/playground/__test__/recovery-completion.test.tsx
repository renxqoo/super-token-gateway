import { useWalletQuery } from '../../console/billing/query';
import { renderHookWithPlaygroundQuery as renderHook } from '../testing/query-provider';
import { act, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ChatSnapshot, PendingChat } from '../chat-history';
import { parseChatSnapshot } from '../chat-history-schema';
import { operations } from '../contract';
import { createSubmission } from '../request-recovery';
import { messageText } from '../chat-window';
import { replayChat } from '../service/text.server';
import { useChatRequest } from '../use-chat-request';

const identity = { id: '42', issuer: 'https://core.example' };
const model = { id: 'published/chat', slug: 'chat', name: 'Chat', locale: 'en' };

function snapshot(): ChatSnapshot {
  const requests: PendingChat[] = Array.from({ length: 21 }, (_, index) => ({
    original: {
      intentId: crypto.randomUUID(),
      requestId: `saved_request_${index}`,
      model: model.id,
      path: '/pg/chat/completions',
      createdAt: index,
    },
    userMessageId: `u${index}`,
    unfinished: index === 20,
  }));
  return {
    conversationId: crypto.randomUUID(),
    draft: '',
    settings: { maxOutputTokens: '256', temperature: '', reasoningEffort: '', systemPrompt: '' },
    messages: Array.from({ length: 21 }, (_, index) => [
      {
        id: `u${index}`,
        role: 'user' as const,
        parts: [{ type: 'text' as const, text: `Question(${index})` }],
      },
      {
        id: `a${index}`,
        role: 'assistant' as const,
        parts: [
          { type: 'text' as const, text: index === 20 ? 'Visible partial' : `Answer(${index})` },
        ],
      },
    ]).flat(),
    requests,
    pending: requests[20],
  };
}

function replay(finishReason: string | undefined, complete: boolean, text: string) {
  const native = [
    { delta: { role: 'assistant', content: text }, finish_reason: null },
    ...(finishReason === undefined ? [] : [{ delta: {}, finish_reason: finishReason }]),
  ]
    .map(
      (choice) =>
        `data: ${JSON.stringify({ id: 'saved_chat', object: 'chat.completion.chunk', created: 1, model: model.id, choices: [{ index: 0, ...choice }] })}\n\n`,
    )
    .join('');
  return replayChat(
    new Response(complete ? `${native}data: [DONE]\n\n` : native, {
      headers: { 'Content-Type': 'text/event-stream' },
    }),
    model.id,
    {
      headers: new Headers({
        'X-OneAster-Recovery-Complete': String(complete),
        'X-OneAster-Recovery-Status': complete ? 'completed' : 'interrupted',
      }),
    },
  );
}

test('automatic replay of a lost POST keeps an incomplete 21st reply out of the next request', async () => {
  const saved = snapshot();
  saved.messages = saved.messages.slice(0, 40);
  saved.requests = saved.requests?.slice(0, 20);
  saved.pending = saved.requests?.at(-1);
  const sent: { messages: { role: string; content: string }[] }[] = [];
  const fetcher = vi.fn((url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      if (typeof init.body !== 'string') throw new Error('Expected a JSON request');
      sent.push(JSON.parse(init.body));
      if (sent.length === 1) return Promise.reject(new TypeError('Response lost'));
      return Promise.resolve(replay('stop', true, 'New answer'));
    }

    if (url.includes('result=1')) return Promise.resolve(replay('stop', false, 'Partial answer'));
    return Promise.resolve(
      Response.json({
        request_id: 'original_request',
        status: 'interrupted',
        result_available: true,
      }),
    );
  });
  vi.stubGlobal('fetch', fetcher);
  const onFeedback = vi.fn();
  const { result } = renderHook(() =>
    useChatRequest(model, identity, { onResponse: vi.fn(), onFeedback, snapshot: saved }),
  );
  await act(() => result.current.sendMessage({ text: 'Interrupted question' }));
  expect(sent).toHaveLength(1);
  expect(result.current.messages.map(messageText).at(-1)).toBe('Partial answer');
  expect(result.current.pending?.unfinished).toBe(true);
  expect(result.current.messages).toHaveLength(42);
  expect(result.current.messages[0].id).toBe('u0');
  expect(onFeedback).toHaveBeenLastCalledWith({ kind: 'status', message: 'uncertain' });
  await act(() => result.current.sendMessage({ text: 'New question' }));
  expect(sent).toHaveLength(2);
  expect(sent[1].messages).toHaveLength(39);
  expect(sent[1].messages).toContainEqual({ role: 'user', content: 'Question(1)' });
  expect(sent[1].messages).not.toContainEqual({ role: 'user', content: 'Interrupted question' });
  expect(sent[1].messages).not.toContainEqual({ role: 'assistant', content: 'Partial answer' });
});

test('a second disconnect during replay preserves the longer reply already visible', async () => {
  const saved = snapshot();
  const knownText = 'Visible partial with the next paragraph already received';
  const last = saved.messages.at(-1);
  if (!last) throw new Error('Missing last message');
  last.parts = [{ type: 'text', text: knownText }];
  const reader = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      if (!url.includes('result=1'))
        return Promise.resolve(Response.json({ status: 'completed', result_available: true }));
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const event of [
            { type: 'start', messageId: 'replay' },
            { type: 'text-start', id: 'replay-text' },
            { type: 'text-delta', id: 'replay-text', delta: 'Visible partial' },
          ])
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
        },
        pull(controller) {
          reader.resolve(controller);
        },
      });
      return Promise.resolve(
        new Response(body, { headers: { 'X-OneAster-Recovery-Complete': 'true' } }),
      );
    }),
  );
  const onFeedback = vi.fn();
  const { result } = renderHook(() =>
    useChatRequest(model, identity, { onResponse: vi.fn(), onFeedback, snapshot: saved }),
  );
  const controller = await reader.promise;
  await waitFor(() => expect(result.current.recovering).toBe(true));
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    controller.error(new TypeError('Replay connection lost'));
  });
  await waitFor(() =>
    expect(onFeedback).toHaveBeenCalledWith({ kind: 'status', message: 'uncertain' }),
  );
  expect(result.current.pending?.unfinished).toBe(true);
  expect(messageText(result.current.messages[41])).toBe(knownText);
});

test('unmount cancels a pending wallet read started by a recovered chat', async () => {
  const saved = snapshot();
  const wallet = Promise.withResolvers<Response>();
  let signal: AbortSignal | null | undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      if (url.includes('/api/console/billing/wallet')) {
        signal = init?.signal;
        return wallet.promise;
      }
      if (url.includes('result=1')) return Promise.resolve(replay('stop', true, 'Complete reply'));
      return Promise.resolve(Response.json({ status: 'completed', result_available: true }));
    }),
  );
  const onFeedback = vi.fn();
  const { unmount } = renderHook(() => {
    useWalletQuery({
      owner: identity,
      result: { ok: true, data: { userId: identity.id, balanceMicro: '25000' } },
      dataUpdatedAt: Date.now(),
    });
    return useChatRequest(model, identity, { onResponse: vi.fn(), onFeedback, snapshot: saved });
  });
  await waitFor(() => expect(onFeedback).toHaveBeenCalledWith(null));
  expect(signal?.aborted).toBe(false);
  unmount();
  wallet.resolve(new Response(null));
  expect(signal?.aborted).toBe(true);
});

function recovery(
  finishReason: string | undefined,
  complete = true,
  text = 'Visible partial continued',
) {
  const reads: { url: string; method: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url, init) => {
      const address = String(url);
      reads.push({ url: address, method: init?.method ?? 'GET' });

      if (address.includes('result=1'))
        return Promise.resolve(replay(finishReason, complete, text));
      return Promise.resolve(
        Response.json({
          request_id: 'saved_request_20',
          status: 'completed',
          result_available: true,
          response: { complete: true },
        }),
      );
    }),
  );
  return reads;
}

beforeEach(() => sessionStorage.clear());
afterEach(() => vi.unstubAllGlobals());

test.each(['other', undefined])(
  'a complete Core snapshot restores a nonempty reply with native finish_reason=%s',
  async (finishReason) => {
    const reads = recovery(finishReason);
    const saved = snapshot();
    const onFeedback = vi.fn();
    const { result } = renderHook(() =>
      useChatRequest(model, identity, { snapshot: saved, onResponse: vi.fn(), onFeedback }),
    );
    await waitFor(() => expect(onFeedback).toHaveBeenCalledWith(null));
    await waitFor(() => expect(result.current.recovering).toBe(false));
    expect(result.current.pending?.unfinished).toBe(false);
    expect(result.current.messages).toHaveLength(40);
    expect(result.current.messages[0].id).toBe('u1');
    expect(result.current.messages.map(messageText).at(-1)).toBe('Visible partial continued');
    expect(result.current.requests.filter((request) => !request.unfinished)).toHaveLength(20);
    expect(result.current.messages.filter((message) => message.id === 'u20')).toHaveLength(1);
    expect(reads.every((request) => request.method === 'GET')).toBe(true);
    expect(reads).toHaveLength(2);
    expect(reads.every((request) => request.url.includes('request=saved_request_20'))).toBe(true);
  },
);

test.each(['stop', 'length', 'tool_calls', 'content_filter'])(
  'captured native finish_reason=%s completes the same recovered user round without appending a duplicate',
  async (finishReason) => {
    const reads = recovery(finishReason, true, 'Recovered complete answer');
    const saved = snapshot();
    const onFeedback = vi.fn();
    const { result } = renderHook(() =>
      useChatRequest(model, identity, { snapshot: saved, onResponse: vi.fn(), onFeedback }),
    );
    await waitFor(() => expect(onFeedback).toHaveBeenCalledWith(null));
    expect(result.current.pending?.unfinished).toBe(false);
    expect(result.current.messages).toHaveLength(40);
    expect(result.current.messages[0].id).toBe('u1');
    expect(result.current.messages.at(-2)?.id).toBe('u20');
    expect(result.current.messages.map(messageText).at(-1)).toBe('Recovered complete answer');
    expect(result.current.messages.filter((message) => message.id === 'u20')).toHaveLength(1);
    expect(reads.every((request) => request.method === 'GET')).toBe(true);
  },
);

test.each([
  { complete: false, text: 'Visible partial continued' },
  { complete: true, text: '   ' },
])(
  'native stop with capture=$complete and text="$text" cannot complete an unfinished round',
  async ({ complete, text }) => {
    const reads = recovery('stop', complete, text);
    const saved = snapshot();
    const onFeedback = vi.fn();
    const { result } = renderHook(() =>
      useChatRequest(model, identity, { snapshot: saved, onResponse: vi.fn(), onFeedback }),
    );
    await waitFor(() =>
      expect(onFeedback).toHaveBeenCalledWith({ kind: 'status', message: 'uncertain' }),
    );
    expect(result.current.pending?.unfinished).toBe(true);
    expect(result.current.messages).toHaveLength(42);
    expect(result.current.messages[0].id).toBe('u0');
    expect(result.current.messages.map(messageText).at(-1)).toBe(
      complete ? 'Visible partial' : text,
    );
    expect(result.current.requests.filter((request) => !request.unfinished)).toHaveLength(20);
    expect(reads.every((request) => request.method === 'GET')).toBe(true);
  },
);

test.each([false, true])(
  'refresh reconciles an unsaved original while retaining earlier turn states (unfinished=%s)',
  async (unfinished) => {
    const previous = {
      original: {
        intentId: crypto.randomUUID(),
        requestId: 'previous_request',
        model: model.id,
        path: '/pg/chat/completions',
        createdAt: 1,
      },
      userMessageId: 'previous_user',
      unfinished,
    };
    const previousSnapshot = parseChatSnapshot(
      {
        schemaVersion: unfinished ? 1 : 2,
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
            id: 'previous_user',
            role: 'user',
            parts: [{ type: 'text', text: 'Previous question' }],
          },
          {
            id: 'previous_reply',
            role: 'assistant',
            parts: [{ type: 'text', text: 'Previous reply' }],
          },
        ],
        pending: previous,
        requests: unfinished ? undefined : [previous],
      },
      model.id,
    );
    const newer = createSubmission(identity, {
      expectedModelId: model.id,
      operation: operations.chat,
      settings: {},
      messages: [{ role: 'user', content: 'The question not yet saved' }],
    });
    const posts: unknown[] = [];
    const reads: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          if (typeof init.body !== 'string') throw new Error('Expected a JSON request');
          posts.push(JSON.parse(init.body));
        }

        if (url.includes('result=1') || init?.method === 'POST')
          return Promise.resolve(replay('stop', true, 'Recovered newest reply'));
        reads.push(url);
        return Promise.resolve(Response.json({ status: 'completed', result_available: true }));
      }),
    );
    const { result } = renderHook(() =>
      useChatRequest(model, identity, {
        snapshot: previousSnapshot,
        onResponse: vi.fn(),
        onFeedback: vi.fn(),
      }),
    );
    await waitFor(() =>
      expect(result.current.detachedReply?.parts).toContainEqual(
        expect.objectContaining({ type: 'text', text: 'Recovered newest reply' }),
      ),
    );
    expect(result.current.messages.map((message) => message.id).slice(0, 2)).toEqual([
      'previous_user',
      'previous_reply',
    ]);
    expect(reads).toHaveLength(1);
    expect(reads[0]).toContain(`intent=${newer.intentId}`);
    expect(posts).toHaveLength(0);
    await act(() => result.current.sendMessage({ text: 'A new question' }));
    expect(posts).toMatchObject([
      {
        messages: unfinished
          ? [{ role: 'user', content: 'A new question' }]
          : [
              { role: 'user', content: 'Previous question' },
              { role: 'assistant', content: 'Previous reply' },
              { role: 'user', content: 'A new question' },
            ],
      },
    ]);
  },
);
