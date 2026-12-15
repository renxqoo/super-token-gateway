import { afterEach, expect, test, vi } from 'vitest';
import { generationTimeoutMs } from '../../../lib/generation-deadlines';
import { isRecord } from '../../../lib/validation';
import { operations } from '../contract';
import { readChatStream } from '../service/chat-upstream.server';
import { executePlayground } from '../service/execute.server';
import { replayChat } from '../service/text.server';
import { access, mockGateway, payload, readPublication, request, run } from './gateway-fixture';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function send() {
  return run(
    payload('demo/chat', operations.chat, { messages: [{ role: 'user', content: 'Hello' }] }),
  );
}

test('chat delivers the entire reply when native SSE exceeds four MiB', async () => {
  const delta = ' x'.repeat(20);
  const frames = 6500;
  const data = `data: ${JSON.stringify({
    id: 'chatcmpl-long-reply',
    created: 1795090000,
    model: 'demo/chat',
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: { content: delta }, finish_reason: null }],
    provider_metadata: { request_context: 'm'.repeat(512) },
  })}\n\n`;
  const finish =
    'data: {"choices":[{"index":0,"delta":{"content":" END"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
  expect(Buffer.byteLength(data) * frames).toBeGreaterThan(4 * 1024 * 1024);
  const encoder = new TextEncoder();
  let remaining = frames;
  const paid = vi.fn(
    (_path: string, _init: RequestInit) =>
      new Response(
        new ReadableStream({
          pull(controller) {
            const batch = Math.min(64, remaining);
            remaining -= batch;
            controller.enqueue(encoder.encode(data.repeat(batch)));
            if (remaining === 0) {
              controller.enqueue(encoder.encode(finish));
              controller.close();
            }
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      ),
  );
  mockGateway('demo/chat', 'openai', paid);
  const input = payload('demo/chat', operations.chat, {
    messages: [{ role: 'user', content: 'Hello' }],
    settings: { maxOutputTokens: 130_000 },
  });
  const response = await executePlayground(request(input), access, {
    headers: new Headers(),
    readPublication: async (locale, slug) => {
      const publication = await readPublication(locale, slug);
      return publication && { ...publication, maxOutputTokens: 130_000 };
    },
  });
  const body = await response.text();
  const chunks = body
    .split('\n')
    .filter((line) => line.startsWith('data: {'))
    .map((line): unknown => JSON.parse(line.slice(6)));
  expect(
    chunks
      .flatMap((chunk) =>
        isRecord(chunk) && chunk.type === 'text-delta' && typeof chunk.delta === 'string'
          ? [chunk.delta]
          : [],
      )
      .join(''),
  ).toBe(`${delta.repeat(frames)} END`);
  expect(chunks).toContainEqual({
    type: 'finish',
    finishReason: 'stop',
    messageMetadata: { status: 200, ttftMs: expect.any(Number) },
  });
  expect(paid).toHaveBeenCalledOnce();
  expect(paid.mock.calls[0][1].body).toContain('"max_tokens":130000');
});

test('a chat with continuing data still finishes past the old overall generation deadline', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    if (ms !== generationTimeoutMs) return originalTimeout(ms);
    const deadline = new AbortController();
    setTimeout(() => deadline.abort(new DOMException('Deadline elapsed', 'TimeoutError')), ms);
    return deadline.signal;
  });
  const { stream, source, signal } = controlledChat();
  const response = await stream;
  const result = response.text();
  await vi.advanceTimersByTimeAsync(generationTimeoutMs - 60_000);
  source.enqueue(
    new TextEncoder().encode('data: {"choices":[{"index":0,"delta":{"content":"Hi"}}]}\r'),
  );
  source.enqueue(new TextEncoder().encode('\n\r\n'));
  await vi.advanceTimersByTimeAsync(120_000);
  expect((await signal).aborted).toBe(false);
  source.enqueue(
    new TextEncoder().encode(
      'data: {"choices":[{"index":0,"delta":{"content":" again"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    ),
  );
  source.close();
  expect(await result).toContain('"finishReason":"stop"');
});

test('Core SSE heartbeat comments cannot keep a stalled chat alive', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const { stream, source, signal } = controlledChat();
  const result = (await stream).text();
  const upstream = await signal;
  await vi.advanceTimersByTimeAsync(generationTimeoutMs - 60_000);
  source.enqueue(new TextEncoder().encode(': PING\n\n'));
  await vi.advanceTimersByTimeAsync(60_001);
  expect(upstream.reason).toMatchObject({ name: 'TimeoutError' });
  expect(await result).not.toContain('"finishReason":"stop"');
  expect(vi.getTimerCount()).toBe(0);
});

test('a backpressured chat can resume with a heartbeat after the idle allowance elapsed', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const encoder = new TextEncoder();
  const initial = encoder.encode('data: {"choices":[{"index":0,"delta":{"content":"Hi"}}]}\n\n');
  const heartbeat = encoder.encode(': PING\n\n');
  const finish = encoder.encode('data: [DONE]\n\n');
  const response = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(initial);
        controller.enqueue(heartbeat);
        controller.enqueue(finish);
        controller.close();
      },
    }),
    { headers: { 'Content-Type': 'text/event-stream' } },
  );
  const upstream = new AbortController();
  const stream = readChatStream(response, { upstream, signal: upstream.signal });
  const reader = stream.body?.getReader();
  if (!reader) throw new Error('Missing guarded chat body');
  expect((await reader.read()).value).toEqual(initial);
  await vi.advanceTimersByTimeAsync(generationTimeoutMs + 1000);
  expect((await reader.read()).value).toEqual(heartbeat);
  expect((await reader.read()).value).toEqual(finish);
  expect((await reader.read()).done).toBe(true);
  expect(upstream.signal.aborted).toBe(false);
  reader.releaseLock();
});

test('a single oversized SSE event terminates the chat without a successful finish', async () => {
  const { stream, source } = controlledChat();
  const reader = (await stream).body?.getReader();
  if (!reader) throw new Error('Missing UI chat body');
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  source.enqueue(encoder.encode('data: {"choices":[{"index":0,"delta":{"content":"Hi"}}]}\n\n'));
  let prefix = '';
  while (!prefix.includes('"delta":"Hi"')) {
    const chunk = await reader.read();
    if (chunk.done) throw new Error('Chat ended before displaying the first delta');
    prefix += decoder.decode(chunk.value, { stream: true });
  }
  source.enqueue(encoder.encode('data: '));
  const block = new Uint8Array(1024 * 1024).fill(97);
  for (let i = 0; i < 8; i += 1) source.enqueue(block);
  source.close();
  await expect(reader.read()).rejects.toThrow('Failed to process successful response');
  reader.releaseLock();
});

test('an already-cancelled replay releases its unread native source', async () => {
  const cancel = vi.fn();
  const source = new ReadableStream<Uint8Array>({ cancel });
  const reason = new DOMException('Replay cancelled', 'AbortError');
  const response = replayChat(
    new Response(source, { headers: { 'Content-Type': 'text/event-stream' } }),
    'demo/chat',
    { headers: new Headers(), signal: AbortSignal.abort(reason) },
  );
  await response.text();
  expect(cancel).toHaveBeenCalledExactlyOnceWith(reason);
  expect(source.locked).toBe(false);
});

function controlledChat() {
  const signal = Promise.withResolvers<AbortSignal>();
  let source!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      source = controller;
    },
  });
  mockGateway('demo/chat', 'openai', (_path, init) => {
    if (!init.signal) throw new Error('Missing chat request signal');
    signal.resolve(init.signal);
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
  });
  return { stream: send(), source, signal: signal.promise };
}

test('live chat exposes the upstream token count, status and time to first text without replay timings', async () => {
  const data =
    'data: {"choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":"stop"}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":17,"completion_tokens":23,"total_tokens":40}}\n\ndata: [DONE]\n\n';
  const response = () => new Response(data, { headers: { 'content-type': 'text/event-stream' } });
  mockGateway('demo/chat', 'openai', response);
  const body = await (await send()).text();
  const finish = body.split('\n').find((line) => line.includes('"type":"finish"'));
  expect(JSON.parse(finish?.slice(6) ?? '{}')).toMatchObject({
    finishReason: 'stop',
    messageMetadata: { inputTokens: 17, outputTokens: 23, status: 200, ttftMs: expect.any(Number) },
  });
  const replay = await replayChat(response(), 'demo/chat', { headers: new Headers() }).text();
  expect(replay).not.toContain('ttftMs');
});
