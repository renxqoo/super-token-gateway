import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { executePlayground } from '../service/execute.server';
import { isRecord } from '../../../lib/validation';
import { operations } from '../contract';
import { observeVideo } from '../service/video.server';
import {
  access,
  jsonBody,
  mockGateway,
  mp3,
  mp4,
  payload,
  png,
  readPublication,
  run,
  stubReceiptConfig,
} from './gateway-fixture';

beforeEach(stubReceiptConfig);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test('streams real OpenAI deltas as AI SDK UI messages and forwards prior turns', async () => {
  const messages = [
    { role: 'user', content: 'Call me Jupiter.' },
    { role: 'assistant', content: 'Hello, Jupiter.' },
    { role: 'user', content: 'What is my name?' },
  ];
  mockGateway('demo/chat', 'openai', (path, init) => {
    expect(path).toBe('/pg/chat/completions');
    expect(jsonBody(init)).toMatchObject({
      model: 'demo/chat',
      messages,
      stream: true,
      max_tokens: 1234,
      temperature: 0,
    });
    const chunk = {
      id: 'chatcmpl-fixture',
      created: 1,
      model: 'demo/chat',
      object: 'chat.completion.chunk',
    };
    const chunks = [
      { ...chunk, choices: [{ index: 0, delta: { content: 'Jupiter' }, finish_reason: null }] },
      { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    ]
      .map((part) => `data: ${JSON.stringify(part)}\n\n`)
      .join('');
    return new Response(`${chunks}data: [DONE]\n\n`, {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  });
  const response = await run(
    payload('demo/chat', operations.chat, {
      messages,
      settings: { maxOutputTokens: 1234, temperature: 0 },
    }),
  );
  expect(response.headers.get('x-vercel-ai-ui-message-stream')).toBe('v1');
  expect(await response.text()).toMatch(/"type":"text-delta".*"delta":"Jupiter"/);
});

test('generates an image with Core parameters and returns the decoded image', async () => {
  mockGateway('nano-banana-pro', 'image-generation', (path, init) => {
    expect(path).toBe('/pg/images/generations');
    expect(jsonBody(init)).toMatchObject({
      model: 'nano-banana-pro',
      prompt: 'A blue bird',
      aspect_ratio: 'auto',
      resolution: '2K',
      response_format: 'b64_json',
      n: 1,
    });
    return Response.json({ data: [{ b64_json: Buffer.from(png).toString('base64') }] });
  });
  const response = await run(
    payload('nano-banana-pro', operations.image, {
      prompt: 'A blue bird',
      settings: { aspectRatio: 'auto', resolution: '2K' },
    }),
  );
  expect(response.headers.get('content-type')).toBe('image/png');
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(png);
});

test('image editing sends ordered signed reference URLs as JSON on an original intent retry', async () => {
  const { signedReference } = await import('./gateway-media-fixture');
  const references = [
    signedReference('nano-banana-pro', operations.edit, { name: 'first' }),
    signedReference('nano-banana-pro', operations.edit, { name: 'second' }),
  ];
  const bodies: unknown[] = [];
  mockGateway('nano-banana-pro', 'image-generation', (path, init) => {
    expect(path).toBe('/pg/images/edits');
    expect(new Headers(init.headers).get('Idempotency-Key')).toBe('fixture-original-intent');
    bodies.push(jsonBody(init));
    expect(jsonBody(init)).toMatchObject({ image: references.map(({ url }) => url) });
    return Response.json({ data: [{ b64_json: Buffer.from(png).toString('base64') }] });
  });
  const input = payload('nano-banana-pro', operations.edit, {
    prompt: 'Combine both',
    settings: { aspectRatio: '1:1', resolution: '1K' },
    references,
  });
  await run(input);
  const response = await run(input);
  expect(response.headers.get('content-type')).toBe('image/png');
  expect(bodies).toHaveLength(2);
  expect(bodies[0]).toEqual(bodies[1]);
});

test('polls the original video operation and downloads its bytes without reposting', async () => {
  let polls = 0;
  const transport = mockGateway('runway', 'openai-video', (path, init) => {
    if (path === '/pg/videos') {
      expect(jsonBody(init)).toMatchObject({
        seconds: '5',
        resolution: '720p',
        aspect_ratio: '16:9',
      });
      return Response.json({ id: 'video_fixture', status: 'queued' });
    }
    if (path === '/pg/videos/video_fixture') {
      polls += 1;
      return Response.json({
        id: 'video_fixture',
        model: 'runway',
        status: polls > 1 ? 'completed' : 'processing',
      });
    }
    expect(path).toBe('/pg/videos/video_fixture/content');
    return new Response(mp4, { headers: { 'Content-Type': 'video/mp4' } });
  });
  const receipt = await run(
    payload('runway', operations.video, {
      prompt: 'A slow pan',
      settings: { aspectRatio: '16:9', resolution: '720p', durationSeconds: 5 },
    }),
  );
  expect(receipt.status).toBe(202);
  const accepted: unknown = await receipt.json();
  if (!isRecord(accepted) || typeof accepted.proof !== 'string')
    throw new Error('Missing video proof');
  expect(accepted.taskId).toBe('video_fixture');
  const observation = new Request(
    `https://oneaster.example/api/playground?video=video_fixture&model=runway&proof=${encodeURIComponent(accepted.proof)}`,
  );
  await expect(
    observeVideo(observation, { ...access, user: { ...access.user, id: '41' } }, new Headers()),
  ).rejects.toMatchObject({ status: 403 });
  expect(transport.mock.calls.filter(([url]) => url.pathname.includes('/pg/videos/'))).toHaveLength(
    0,
  );
  expect(polls).toBe(0);
  const pending = await observeVideo(observation, access, new Headers());
  expect(pending.status).toBe(202);
  expect(await pending.text()).toBe('');
  expect(polls).toBe(1);
  expect(transport.mock.calls.some(([url]) => url.pathname.endsWith('/content'))).toBe(false);
  const response = await observeVideo(observation, access, new Headers());
  expect(response.headers.get('content-type')).toBe('video/mp4');
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(mp4);
  expect(transport.mock.calls.filter(([url]) => url.pathname.endsWith('/pg/videos'))).toHaveLength(
    1,
  );
  expect(polls).toBe(2);
}, 10_000);

test('speech ignores a browser inference key and returns wallet audio', async () => {
  mockGateway('voice/model', { endpoint: 'speech', speech: true }, (path, init) => {
    expect(path).toBe('/pg/audio/speech');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer private-wallet-session');
    expect(jsonBody(init)).toEqual({
      model: 'voice/model',
      input: 'Hello world',
      voice: 'alloy',
      instructions: 'Softly',
      response_format: 'mp3',
    });
    return new Response(mp3, { headers: { 'Content-Type': 'audio/mpeg' } });
  });
  const response = await run(
    payload('voice/model', operations.speech, {
      prompt: 'Hello world',
      settings: { voice: 'alloy', instructions: 'Softly' },
    }),
    { 'X-OneAster-Inference-Key': 'sk-fixtureKey1234' },
  );
  expect(response.headers.get('content-type')).toBe('audio/mpeg');
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(mp3);
});

test('unsupported video resolution and duration do not reach a paid endpoint', async () => {
  const transport = mockGateway('runway', 'openai-video', () => {
    throw new Error('Unexpected paid request');
  });
  await expect(
    run(
      payload('runway', operations.video, {
        prompt: 'A slow pan',
        settings: { aspectRatio: '16:9', resolution: '1080p', durationSeconds: 10 },
      }),
    ),
  ).rejects.toMatchObject({ status: 400 });
  expect(transport).toHaveBeenCalledTimes(1);
});

test('does not retry an ambiguous paid image submission', async () => {
  const transport = mockGateway(
    'nano-banana-pro',
    'image-generation',
    () => new Response(null, { status: 502 }),
  );
  await expect(
    run(
      payload('nano-banana-pro', operations.image, {
        prompt: 'A blue bird',
        settings: { aspectRatio: '1:1', resolution: '1K' },
      }),
    ),
  ).rejects.toMatchObject({ status: 502 });
  expect(transport.mock.calls.map(([url]) => url.pathname)).toEqual([
    '/gateway-test/oneaster/v1/model-catalog/detail',
    '/gateway-test/pg/images/generations',
  ]);
});

test('supplier image URLs require Core-declared CDN hosts', async () => {
  const fetcher = mockGateway('nano-banana-pro', 'image-generation', () =>
    Response.json({ data: [{ url: 'https://supplier.example/output.png' }] }),
  );
  await expect(
    run(
      payload('nano-banana-pro', operations.image, {
        prompt: 'A blue bird',
        settings: { aspectRatio: '1:1', resolution: '1K' },
      }),
    ),
  ).rejects.toMatchObject({ status: 502 });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test('an ambiguous provider 402 does not tell the user to recharge their wallet', async () => {
  const transport = mockGateway('demo/chat', 'openai', () =>
    Response.json(
      {
        error: { message: 'Private Core details' },
      },
      { status: 402 },
    ),
  );
  const response = await run(
    payload('demo/chat', operations.chat, { messages: [{ role: 'user', content: 'Hello' }] }),
  );
  const stream = await response.text();
  expect(response.status).toBe(503);
  expect(response.headers.get('X-OneAster-Playground-Error')).toBe('unavailable');
  expect(stream).not.toContain('Private Core details');
  expect(transport).toHaveBeenCalledTimes(2);
});

test.each(
  (
    [
      [403, 'new_api_error', 'insufficient_user_quota', 403, 'balance'],
      [403, 'new_api_error', 'pre_consume_token_quota_failed', 403, 'keyQuota'],
      [402, 'insufficient_quota', 'insufficient_quota', 503, 'unavailable'],
      [403, 'upstream_error', 'insufficient_quota', 503, 'unavailable'],
      [402, 'upstream_error', 'insufficient_user_quota', 503, 'unavailable'],
      [401, 'new_api_error', 'insufficient_user_quota', 401, null],
    ] as const
  ).map(([status, type, code, expectedStatus, expectedCode]) => ({
    status,
    type,
    code,
    expectedStatus,
    expectedCode,
  })),
)(
  'chat HTTP $status with $type/$code distinguishes local quota from upstream rejection',
  async ({ status, type, code, expectedStatus, expectedCode }) => {
    const transport = mockGateway('demo/chat', 'openai', () =>
      Response.json(
        { error: { type, code, message: 'PRIVATE_PROVIDER_KEY_AND_BALANCE' } },
        { status, headers: { 'X-OneAster-Request-ID': 'original_request' } },
      ),
    );
    const response = await run(
      payload('demo/chat', operations.chat, { messages: [{ role: 'user', content: 'Hello' }] }),
    );
    expect(response.status).toBe(expectedStatus);
    expect(response.headers.get('X-OneAster-Playground-Error')).toBe(expectedCode);
    expect(response.headers.get('X-OneAster-Request-ID')).toBe('original_request');
    expect(await response.text()).not.toContain('PRIVATE_PROVIDER_KEY_AND_BALANCE');
    expect(transport).toHaveBeenCalledTimes(2);
  },
);

test.each(['{broken', 'x'.repeat(17000)])(
  'unreadable supplier denial remains unavailable without leaking or retrying',
  async (body) => {
    const transport = mockGateway('demo/chat', 'openai', () => new Response(body, { status: 402 }));
    const response = await run(
      payload('demo/chat', operations.chat, { messages: [{ role: 'user', content: 'Hello' }] }),
    );
    expect(response.status).toBe(503);
    expect(response.headers.get('X-OneAster-Playground-Error')).toBe('unavailable');
    expect(await response.json()).toEqual({ ok: false });
    expect(transport).toHaveBeenCalledTimes(2);
  },
);

test('a chat-only Core model cannot reach the speech endpoint', async () => {
  const forward = vi.fn(() => new Response(null, { status: 500 }));
  mockGateway('voice/model', 'openai', forward);
  await expect(
    run(payload('voice/model', operations.speech, { prompt: 'Hello', settings: {} }), {
      'X-OneAster-Inference-Key': 'sk-fixtureKey1234',
    }),
  ).rejects.toMatchObject({ status: 422 });
  expect(forward).not.toHaveBeenCalled();
});

test('video generation rejects a duration outside the published Core whitelist', async () => {
  const forward = vi.fn(() => new Response(null, { status: 500 }));
  mockGateway('runway', { endpoint: 'openai-video', durations: [5] }, forward);
  await expect(
    run(
      payload('runway', operations.video, {
        prompt: 'A slow pan',
        settings: { aspectRatio: '16:9', resolution: '720p', durationSeconds: 10 },
      }),
    ),
  ).rejects.toMatchObject({ status: 400 });
  expect(forward).not.toHaveBeenCalled();
});

test('a stalled request body is cancelled before accessing Core', async () => {
  vi.useFakeTimers();
  try {
    const cancel = vi.fn();
    const forward = vi.fn();
    vi.stubGlobal('fetch', forward);
    const stalled = new Request('https://oneaster.example/api/playground', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: new ReadableStream({ cancel }),
    });
    const result = expect(
      executePlayground(stalled, access, { headers: new Headers(), readPublication }),
    ).rejects.toMatchObject({
      status: 504,
    });
    await vi.advanceTimersByTimeAsync(5000);
    await result;
    expect(cancel).toHaveBeenCalledOnce();
    expect(forward).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test('a stalled supplier error body is cancelled and remains unavailable without retry', async () => {
  const { createCore } = await import('../service/core.server');
  const { access: gatewayAccess } = await import('./gateway-fixture');
  const cancelled = vi.fn();
  const fetcher = vi.fn(() =>
    Promise.resolve(new Response(new ReadableStream({ cancel: cancelled }), { status: 402 })),
  );
  const core = createCore(gatewayAccess, new AbortController().signal, { fetcher });
  await expect(core.request('/pg/chat/completions', { method: 'POST' })).rejects.toMatchObject({
    status: 503,
    code: 'unavailable',
  });
  expect(cancelled).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledTimes(1);
});
