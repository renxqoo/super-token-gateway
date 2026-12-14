import { renderHookWithPlaygroundQuery as renderHook } from '../testing/query-provider';
import { waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { clearAccountSessionStorage } from '../../../lib/account-session-storage';
import { operations } from '../contract';
import { createSubmission, sendSubmission, recoverSubmission } from '../request-recovery';

import { useChatRequest } from '../use-chat-request';

const model = { id: 'published/chat', slug: 'chat', name: 'Chat', locale: 'en' };
const identity = { id: '42', issuer: 'https://core.example' };
function original() {
  return createSubmission(identity, {
    expectedModelId: model.id,
    operation: operations.chat,
    settings: { maxOutputTokens: 256 },
    messages: [{ role: 'user', content: 'Private prompt' }],
  });
}
beforeEach(() => sessionStorage.clear());
afterEach(() => vi.unstubAllGlobals());

test('late response after cancellation cannot recreate cleared account request metadata', async () => {
  const response = Promise.withResolvers<Response>();
  vi.stubGlobal(
    'fetch',
    vi.fn(() => response.promise),
  );
  const controller = new AbortController();
  const submission = original();
  const pending = sendSubmission(identity, submission, controller.signal);
  controller.abort();
  clearAccountSessionStorage();
  response.resolve(
    new Response('late body', { headers: { 'X-OneAster-Request-ID': 'request_late' } }),
  );
  await expect(pending).rejects.toThrow();
  expect(Object.values(sessionStorage)).toEqual([]);
});

test('late parsed recovery snapshot after cancellation cannot recreate another account metadata', async () => {
  const parsed = Promise.withResolvers<object>();
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: () => parsed.promise,
      }),
    ),
  );
  const controller = new AbortController();
  const submission = original();
  const pending = recoverSubmission(identity, submission, { signal: controller.signal });
  await Promise.resolve();
  controller.abort();
  clearAccountSessionStorage();
  parsed.resolve({
    request_id: 'request_late',
    status: 'completed',
    result_available: true,
    response: { complete: true },
  });
  await expect(pending).rejects.toThrow();
  expect(Object.values(sessionStorage)).toEqual([]);
});

test('an error event closes the open recovery response body', async () => {
  const cancel = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) =>
      Promise.resolve(
        url.includes('result=1')
          ? new Response(
              new ReadableStream({
                start(controller) {
                  controller.enqueue(
                    new TextEncoder().encode(
                      'data: {"type":"error","errorText":"Replay failed"}\n\n',
                    ),
                  );
                },
                cancel,
              }),
            )
          : Response.json({ status: 'completed', result_available: true }),
      ),
    ),
  );
  const onFeedback = vi.fn();
  createSubmission(identity, {
    expectedModelId: model.id,
    operation: operations.chat,
    settings: {},
  });
  renderHook(() => useChatRequest(model, identity, { onResponse: vi.fn(), onFeedback }));
  await waitFor(() =>
    expect(onFeedback).toHaveBeenCalledWith({ kind: 'status', message: 'uncertain' }),
  );
  await waitFor(() => expect(cancel).toHaveBeenCalledOnce());
});
