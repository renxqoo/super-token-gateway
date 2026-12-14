import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { operations } from '../contract';
import { executePlayground } from '../service/execute.server';
import {
  access,
  jsonBody,
  mockGateway,
  payload,
  png,
  readPublication,
  request,
  run,
  stubReceiptConfig,
} from './gateway-fixture';

beforeEach(stubReceiptConfig);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test('a mismatched model kind and a changed Model ID stop before querying Core', async () => {
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  const input = payload('runway', operations.animate, {
    expectedModelId: 'old-model',
    prompt: 'Frame',
    settings: { resolution: '720p', durationSeconds: 5 },
  });
  await expect(run(input)).rejects.toMatchObject({ status: 409, code: 'modelChanged' });
  await expect(
    executePlayground(request({ ...input, expectedModelId: 'runway' }), access, {
      headers: new Headers(),
      readPublication: async (locale, slug) => {
        const publication = await readPublication(locale, slug);
        return publication && { ...publication, kind: 'image' };
      },
    }),
  ).rejects.toMatchObject({ status: 422, code: 'unavailable' });
  expect(fetcher).not.toHaveBeenCalled();
});

test('a truncated second PNG prevents every upstream upload', async () => {
  const handler = vi.fn(() => new Response(null, { status: 500 }));
  mockGateway('nano-banana-pro', 'image-generation', handler);
  const form = new FormData();
  form.set(
    'payload',
    JSON.stringify(
      payload('nano-banana-pro', operations.edit, {
        prompt: 'Combine both',
        settings: { aspectRatio: '1:1', resolution: '1K' },
      }),
    ),
  );
  form.append('reference', new File([png], 'first.png', { type: 'image/png' }));
  form.append('reference', new File([png.slice(0, 33)], 'truncated.png', { type: 'image/png' }));
  await expect(run(form)).rejects.toMatchObject({ status: 415 });
  expect(handler).not.toHaveBeenCalled();
});

test('ordinary first-frame video omits aspect ratio and the receipt rejected by KIE with a 400', async () => {
  const { signedReference } = await import('./gateway-media-fixture');
  const reference = signedReference('runway', operations.animate, {
    name: 'frame',
    role: 'first_frame',
  });
  const handler = vi.fn((path: string, init: RequestInit) => {
    expect(path).toBe('/pg/videos');
    const body = jsonBody(init);
    expect(body).toMatchObject({
      seconds: '5',
      resolution: '720p',
      input_reference: reference.url,
    });
    expect(body).not.toHaveProperty('image_receipt');
    expect(body).not.toHaveProperty('aspect_ratio');
    expect(body).not.toHaveProperty('proof');
    return Response.json({ id: 'video_first_frame', status: 'queued' });
  });
  mockGateway('runway', 'openai-video', handler);
  const response = await run(
    payload('runway', operations.animate, {
      prompt: 'Animate the frame',
      settings: { resolution: '720p', durationSeconds: 5 },
      references: [reference],
    }),
  );
  expect(response.status).toBe(202);
  expect(await response.json()).toMatchObject({
    taskId: 'video_first_frame',
    proof: expect.any(String),
  });
  expect(handler).toHaveBeenCalledTimes(1);
});

test('standard controls on a chat with a published reasoning task reach Core without an explicit field table', async () => {
  const handler = vi.fn((_path: string, init: RequestInit) => {
    expect(jsonBody(init)).toMatchObject({ reasoning_effort: 'medium' });
    expect(jsonBody(init)).not.toHaveProperty('temperature');
    return new Response('data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  });
  mockGateway('demo/chat', 'openai', handler);
  const input = payload('demo/chat', operations.chat, {
    settings: { reasoningEffort: 'medium' },
    messages: [{ role: 'user', content: 'Hello' }],
  });
  const result = await executePlayground(request(input), access, {
    headers: new Headers(),
    readPublication: async (locale, slug) => {
      const pub = await readPublication(locale, slug);
      return (
        pub && { ...pub, tasks: ['chat', 'reasoning'], fields: [], outputModalities: ['text'] }
      );
    },
  });
  await result.text();
  expect(handler).toHaveBeenCalledOnce();
});

test('selected reasoning effort reaches the Core chat body', async () => {
  mockGateway('demo/chat', 'openai', (path, init) => {
    expect(path).toBe('/pg/chat/completions');
    expect(jsonBody(init)).toMatchObject({ reasoning_effort: 'low' });
    return new Response('data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const response = await run(
    payload('demo/chat', operations.chat, {
      settings: { reasoningEffort: 'low' },
      messages: [{ role: 'user', content: 'Hello' }],
    }),
  );
  expect(await response.text()).not.toContain('playground_422');
});

test('a valid GPT-6 Sol reply survives SDK temperature rules after the native POST', async () => {
  const model = 'gpt-6-sol';
  const generate = vi.fn((path: string, init: RequestInit) => {
    expect(path).toBe('/pg/chat/completions');
    expect(jsonBody(init)).toMatchObject({ model, temperature: 0.7, max_tokens: 256 });
    return new Response(
      'data: {"id":"chat_sol","choices":[{"index":0,"delta":{"content":"Valid Core reply"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } },
    );
  });
  mockGateway(model, 'openai', generate);
  const response = await executePlayground(
    request(
      payload(model, operations.chat, {
        settings: { temperature: 0.7, maxOutputTokens: 256 },
        messages: [{ role: 'user', content: 'Question' }],
      }),
    ),
    access,
    {
      headers: new Headers(),
      readPublication: async () => {
        const publication = await readPublication('en', 'demo-chat');
        return publication && { ...publication, modelId: model };
      },
    },
  );
  expect(await response.text()).toContain('Valid Core reply');
  expect(generate).toHaveBeenCalledOnce();
});

test.each([
  '{"model":"demo/chat","messages":[{"role":"user","content":"Question","tool_calls":[{"id":"hidden"}]}],"messa\\u0067es":[{"role":"user","content":"Question"}],"stream":true,"max_tokens":4096}',
  '{"model":"demo/chat","messages":[{"role":"user","content":"Question","cont\\u0065nt":"Question"}],"stream":true,"max_tokens":4096}',
  '{"model":"demo/chat","messages":[{"role":"user","content":"Question"}],"stream":true,"max_tokens":4096.0}',
])('ambiguous native chat JSON is rejected before forwarding', async (nativeBody) => {
  const gateway = mockGateway(
    'demo/chat',
    'openai',
    () => new Response('data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } }),
  );
  await expect(
    run(
      payload('demo/chat', operations.chat, {
        messages: [{ role: 'user', content: 'Question' }],
        nativeBody,
      }),
    ),
  ).rejects.toMatchObject({ status: 400 });
  expect(gateway).not.toHaveBeenCalled();
});

test('a text envelope over 256 KiB reaches neither catalog nor generation', async () => {
  const gateway = mockGateway(
    'demo/chat',
    'openai',
    () => new Response('data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } }),
  );
  const content = '字'.repeat(32_000);
  await expect(
    run(
      payload('demo/chat', operations.chat, {
        messages: [
          { role: 'user', content },
          { role: 'assistant', content },
          { role: 'user', content },
        ],
      }),
    ),
  ).rejects.toMatchObject({ status: 413 });
  expect(gateway).not.toHaveBeenCalled();
});

test('disallowed chat combination has a field error and never opens an inference stream', async () => {
  const handler = vi.fn(() => new Response(null, { status: 500 }));
  mockGateway('demo/chat', 'openai', handler);
  await expect(
    run(
      payload('demo/chat', operations.chat, {
        settings: { reasoningEffort: 'low', temperature: 0 },
        messages: [{ role: 'user', content: 'Hello' }],
      }),
    ),
  ).rejects.toMatchObject({ status: 422, code: 'invalid', field: 'temperature' });
  expect(handler).not.toHaveBeenCalled();
});

test('system prompt remains a separate native instruction and published output above 4096 reaches the stream', async () => {
  mockGateway('demo/chat', 'openai', (path, init) => {
    expect(path).toBe('/pg/chat/completions');
    expect(jsonBody(init)).toMatchObject({
      max_tokens: 8000,
      messages: [
        { role: 'system', content: '  Preserve system whitespace  ' },
        { role: 'user', content: '  Preserve question whitespace  ' },
      ],
    });
    return new Response('data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const response = await executePlayground(
    request(
      payload('demo/chat', operations.chat, {
        systemPrompt: '  Preserve system whitespace  ',
        settings: { maxOutputTokens: 8000 },
        messages: [{ role: 'user', content: '  Preserve question whitespace  ' }],
      }),
    ),
    access,
    {
      headers: new Headers(),
      readPublication: async (locale, slug) => {
        const published = await readPublication(locale, slug);
        return published && { ...published, maxOutputTokens: 16000 };
      },
    },
  );
  expect(await response.text()).not.toContain('playground_422');
});

test('an output setting above the published model limit is rejected before any inference', async () => {
  const handler = vi.fn(() => new Response(null, { status: 500 }));
  mockGateway('demo/chat', 'openai', handler);
  await expect(
    executePlayground(
      request(
        payload('demo/chat', operations.chat, {
          settings: { maxOutputTokens: 8001 },
          messages: [{ role: 'user', content: 'Question' }],
        }),
      ),
      access,
      {
        headers: new Headers(),
        readPublication: async (locale, slug) => {
          const published = await readPublication(locale, slug);
          return published && { ...published, maxOutputTokens: 8000 };
        },
      },
    ),
  ).rejects.toMatchObject({ status: 422, code: 'invalid', field: 'maxOutputTokens' });
  expect(handler).not.toHaveBeenCalled();
});
