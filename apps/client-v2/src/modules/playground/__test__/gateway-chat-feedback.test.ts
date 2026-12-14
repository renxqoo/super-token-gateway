import { setImmediate } from 'node:timers/promises';
import { afterEach, expect, test, vi } from 'vitest';
import { operations } from '../contract';
import { executePlayground } from '../service/execute.server';
import { access, mockGateway, payload, readPublication, request, run } from './gateway-fixture';

afterEach(() => vi.unstubAllGlobals());

function send() {
  return run(
    payload('demo/chat', operations.chat, { messages: [{ role: 'user', content: 'Hello' }] }),
  );
}

test('a browser disconnect during preflight prevents a paid chat submission', async () => {
  const browser = new AbortController();
  const paid = vi.fn(() => new Response(null, { status: 503 }));
  mockGateway('demo/chat', 'openai', paid);
  const input = payload('demo/chat', operations.chat, {
    messages: [{ role: 'user', content: 'Hello' }],
  });
  await expect(
    executePlayground(request(input, undefined, browser.signal), access, {
      headers: new Headers(),
      readPublication: (locale, slug) => {
        browser.abort();
        return readPublication(locale, slug);
      },
    }),
  ).rejects.toMatchObject({ code: 'preflight' });
  expect(paid).not.toHaveBeenCalled();
});

test.each([
  { status: 503, type: 'upstream_error', code: 'overloaded', source: 'core' },
  { status: 503, type: 'oneaster_error', code: 'intent_storage_unavailable', source: null },
  { status: 409, type: 'oneaster_error', code: 'request_in_progress', source: null },
  { status: 409, type: 'oneaster_error', code: 'idempotency_conflict', source: 'core' },
])(
  'a Core rejection $code preserves only explicit generation failures',
  async ({ status, type, code, source }) => {
    mockGateway('demo/chat', 'openai', () =>
      Response.json({ error: { type, code, message: 'Private details' } }, { status }),
    );
    const response = await send();
    expect(response.status).toBe(status);
    expect(response.headers.get('X-OneAster-Playground-Error-Source')).toBe(source);
    expect(await response.text()).not.toContain('Private details');
  },
);

test('an unstructured 502 upstream response has no Core business error provenance', async () => {
  mockGateway('demo/chat', 'openai', () => new Response('Proxy error', { status: 502 }));
  const response = await send();
  expect(response.status).toBe(502);
  expect(response.headers.get('X-OneAster-Playground-Error-Source')).toBeNull();
  expect(await response.text()).not.toContain('Proxy error');
});

test('a rejected Core connection is not reported as a Core generation error', async () => {
  mockGateway('demo/chat', 'openai', () => Promise.reject(new TypeError('fetch failed')));
  const response = await send();
  expect(response.status).toBe(502);
  expect(response.headers.get('X-OneAster-Playground-Error-Source')).toBeNull();
});

test.each([
  {
    case: 'before text',
    text: '',
    frame: '{"error":{"message":"Private details"}}',
    error: 'playground_core_error',
  },
  {
    case: 'after text',
    text: 'data: {"choices":[{"index":0,"delta":{"content":"Visible text"}}]}\n\n',
    frame: '{"error":{"message":"Private details","type":"server_error"}}',
    error: 'playground_core_error',
  },
  {
    case: 'invalid frame',
    text: '',
    frame: '{"choices":null}',
    error: 'playground_stream_interrupted',
  },
])(
  'distinguishes a native SSE error $case from local stream handling',
  async ({ text, frame, error }) => {
    mockGateway(
      'demo/chat',
      'openai',
      () =>
        new Response(`${text}data: ${frame}\n\ndata: [DONE]\n\n`, {
          headers: { 'Content-Type': 'text/event-stream' },
        }),
    );
    const stream = await (await send()).text();
    expect(stream).toContain(`"errorText":"${error}"`);
    if (text) expect(stream).toContain('"delta":"Visible text"');
    expect(stream).not.toContain('Private details');
  },
);

test.each(['disconnect', 'cancel body'])(
  '%s stops the browser chat but reads the original Gateway terminal event',
  async (stop) => {
    const browser = new AbortController();
    const finish = Promise.withResolvers<void>();
    const firstTail = Promise.withResolvers<void>();
    const readingTerminal = vi.fn();
    const cancel = vi.fn();
    const paid = vi.fn((_path: string, init: RequestInit) => {
      let first = true;
      let remaining = 100;
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (first) {
            first = false;
            controller.enqueue(
              encoder.encode('data: {"choices":[{"index":0,"delta":{"content":"Hi"}}]}\n\n'),
            );
            return;
          }
          await finish.promise;
          if (init.signal?.aborted || cancel.mock.calls.length > 0) return;
          if (remaining-- > 0) {
            firstTail.resolve();
            controller.enqueue(
              encoder.encode('data: {"choices":[{"index":0,"delta":{"content":"."}}]}\n\n'),
            );
            return;
          }
          controller.enqueue(
            encoder.encode(
              'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
            ),
          );
          controller.close();
          readingTerminal();
        },
        cancel,
      });
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
    });
    mockGateway('demo/chat', 'openai', paid);
    const input = payload('demo/chat', operations.chat, {
      messages: [{ role: 'user', content: 'Hello' }],
    });
    const response = await run(input, undefined, browser.signal);
    const reader = response.body?.getReader();
    expect((await reader?.read())?.done).toBe(false);
    finish.resolve();
    await firstTail.promise;
    await setImmediate();
    expect(readingTerminal).not.toHaveBeenCalled();
    if (stop === 'disconnect') browser.abort();
    else await reader?.cancel();
    expect(paid).toHaveBeenCalledOnce();
    expect(paid.mock.calls[0]?.[1].signal?.aborted).toBe(false);
    await vi.waitFor(() => expect(readingTerminal).toHaveBeenCalledOnce());
    expect(cancel).not.toHaveBeenCalled();
  },
);

test('disconnect before Gateway response headers still consumes the accepted chat through completion', async () => {
  const browser = new AbortController();
  const started = Promise.withResolvers<void>();
  const upstream = Promise.withResolvers<Response>();
  const saved = vi.fn();
  const paid = vi.fn(() => {
    started.resolve();
    return upstream.promise;
  });
  mockGateway('demo/chat', 'openai', paid);
  const result = run(
    payload('demo/chat', operations.chat, { messages: [{ role: 'user', content: 'Hello' }] }),
    undefined,
    browser.signal,
  );
  await started.promise;
  browser.abort();
  let remaining = 100;
  const encoder = new TextEncoder();
  upstream.resolve(
    new Response(
      new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            if (remaining-- > 0) {
              controller.enqueue(
                encoder.encode('data: {"choices":[{"index":0,"delta":{"content":"."}}]}\n\n'),
              );
              return;
            }
            const data =
              'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
            controller.enqueue(encoder.encode(data));
            controller.close();
            saved();
          },
        },
        { highWaterMark: 0 },
      ),
      { headers: { 'Content-Type': 'text/event-stream' } },
    ),
  );
  expect(await (await result).text()).toBe('');
  await vi.waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(paid).toHaveBeenCalledOnce();
});
