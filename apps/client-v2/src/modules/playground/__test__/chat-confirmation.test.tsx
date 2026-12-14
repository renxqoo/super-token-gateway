import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useWalletQuery } from '../../console/billing/query';
import { useChatRequest } from '../use-chat-request';
import {
  PlaygroundQueryTestProvider,
  playgroundQueryOwner as owner,
} from '../testing/query-provider';

const model = { id: 'demo/chat', name: 'Chat', slug: 'demo-chat', locale: 'en' };
const encoder = new TextEncoder();
function event(value: unknown) {
  return encoder.encode(`data: ${JSON.stringify(value)}\n\n`);
}
function replay() {
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(event({ type: 'start', messageId: 'assistant' }));
        controller.enqueue(event({ type: 'text-start', id: 'text' }));
        controller.enqueue(event({ type: 'text-delta', id: 'text', delta: 'Complete answer' }));
        controller.enqueue(event({ type: 'text-end', id: 'text' }));
        controller.enqueue(event({ type: 'finish', finishReason: 'stop' }));
        controller.close();
      },
    }),
    {
      headers: {
        'Content-Type': 'text/event-stream',
        'X-OneAster-Recovery-Complete': 'true',
        'X-OneAster-Recovery-Status': 'completed',
        'x-vercel-ai-ui-message-stream': 'v1',
      },
    },
  );
}
beforeEach(() => sessionStorage.clear());
afterEach(() => vi.unstubAllGlobals());

test.each([true, false])(
  'text chunks never refresh wallet; Core completion %s controls confirmation',
  async (complete) => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(sink) {
        controller = sink;
      },
    });
    let walletReads = 0;
    let posts = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation((input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.includes('/wallet')) {
          walletReads++;
          return Promise.resolve(
            Response.json({
              ok: true,
              data: { userId: owner.id, balanceMicro: walletReads === 1 ? '25000' : '24000' },
            }),
          );
        }
        if (init?.method === 'POST') {
          posts++;
          return Promise.resolve(
            new Response(body, {
              headers: {
                'Content-Type': 'text/event-stream',
                'X-OneAster-Recovery-Complete': String(complete),
                'x-vercel-ai-ui-message-stream': 'v1',
              },
            }),
          );
        }
        if (url.includes('result=1')) return Promise.resolve(replay());
        return Promise.resolve(
          Response.json({ request_id: 'original', status: 'completed', result_available: true }),
        );
      }),
    );
    const view = renderHook(
      () => ({
        wallet: useWalletQuery(),
        chat: useChatRequest(model, owner, { onResponse: vi.fn(), onFeedback: vi.fn() }),
      }),
      { wrapper: PlaygroundQueryTestProvider },
    );
    await waitFor(() => expect(view.result.current.wallet.data?.balanceMicro).toBe('25000'));
    let sending: Promise<void> | undefined;
    act(() => {
      sending = view.result.current.chat.sendMessage({ text: 'Question' });
    });
    await waitFor(() => expect(posts).toBe(1));
    await act(async () => {
      controller.enqueue(event({ type: 'start', messageId: 'assistant' }));
      controller.enqueue(event({ type: 'text-start', id: 'text' }));
      controller.enqueue(event({ type: 'text-delta', id: 'text', delta: 'Visible chunk' }));
      await Promise.resolve();
    });
    await waitFor(() => expect(view.result.current.chat.messages.at(-1)?.role).toBe('assistant'));
    expect(walletReads).toBe(1);
    await act(async () => {
      controller.enqueue(event({ type: 'text-end', id: 'text' }));
      controller.enqueue(event({ type: 'finish', finishReason: 'stop' }));
      controller.close();
      await sending;
    });
    await waitFor(() => expect(view.result.current.chat.status).toBe('ready'));
    if (complete) {
      await waitFor(() => expect(view.result.current.wallet.data?.balanceMicro).toBe('24000'));
      expect(walletReads).toBe(2);
    } else {
      expect(walletReads).toBe(1);
      expect(view.result.current.chat.pending?.unfinished).toBe(true);
    }
    expect(posts).toBe(1);
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(([url]) => typeof url === 'string' && url.includes('wallet=1')),
    ).toBe(false);
  },
);

test.each([false, true])(
  'fresh chat receipts can refresh the wallet after a same-owner epoch change with an old pending request=%s',
  async (oldPending) => {
    const { createPlaygroundQueryHarness } = await import('../testing/query-provider');
    const pending = Promise.withResolvers<Response>();
    let walletReads = 0;
    let posts = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation((input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.includes('/wallet')) {
          walletReads++;
          return Promise.resolve(
            Response.json({ ok: true, data: { userId: owner.id, balanceMicro: '25000' } }),
          );
        }
        if (init?.method === 'POST')
          return ++posts === 1 && oldPending ? pending.promise : Promise.resolve(replay());
        if (url.includes('result=1')) return Promise.resolve(replay());
        return Promise.resolve(
          Response.json({ request_id: 'original', status: 'completed', result_available: true }),
        );
      }),
    );
    const f = createPlaygroundQueryHarness();
    const view = renderHook(
      () => ({
        wallet: useWalletQuery(),
        chat: useChatRequest(model, owner, { onResponse: vi.fn(), onFeedback: vi.fn() }),
      }),
      { wrapper: f.Provider },
    );
    await waitFor(() => expect(walletReads).toBe(1));
    let old: Promise<void> | undefined;
    if (oldPending) {
      act(() => {
        old = view.result.current.chat.sendMessage({ text: 'Old question' });
      });
      await waitFor(() => expect(posts).toBe(1));
    }
    act(() => {
      const confirm = f.scope().rejectIdentity();
      confirm();
    });
    await waitFor(() => expect(walletReads).toBe(2));
    await waitFor(() => expect(view.result.current.wallet.isFetching).toBe(false));
    if (oldPending) {
      await act(async () => {
        pending.resolve(replay());
        await old;
      });
      expect(walletReads).toBe(2);
    }
    await act(() => view.result.current.chat.sendMessage({ text: 'New authorized question' }));
    await waitFor(() => expect(walletReads).toBe(3));
    expect(posts).toBe(oldPending ? 2 : 1);
  },
);
