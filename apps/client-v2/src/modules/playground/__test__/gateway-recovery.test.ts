import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { operations } from '../contract';
import { mockGateway, payload, png, run, stubReceiptConfig } from './gateway-fixture';

beforeEach(stubReceiptConfig);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const intent = '122721c0-37f5-4f46-b62b-e54e761edbe8';

test.each(['task_image', 'different_task'])(
  'refresh checks a running image task identity %s without starting a generation',
  async (taskId) => {
    const { recoverPlayground } = await import('../service/recovery.server');
    const { access } = await import('./gateway-fixture');
    const transport = mockGateway('nano-banana-pro', 'image-generation', (path) => {
      expect(path).toBe('/pg/requests/by-intent');
      return Response.json({
        request_id: 'request_image',
        request_path: '/pg/images/generations',
        status: 'running',
        result_available: false,
        task_id: taskId,
        task_status: 'IN_PROGRESS',
        task_status_url: '/pg/tasks/task_image',
        response: null,
      });
    });
    const pending = recoverPlayground(
      new Request(`https://oneaster.example/api/playground?intent=${intent}&model=nano-banana-pro`),
      access,
      new Headers(),
    );
    if (taskId === 'different_task') await expect(pending).rejects.toMatchObject({ status: 502 });
    else {
      const response = await pending;
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ status: 'running', task_id: 'task_image' });
    }
    expect(transport).toHaveBeenCalledTimes(1);
  },
);

test('image response loss can be correlated with the original browser intent and request ID', async () => {
  mockGateway('nano-banana-pro', 'image-generation', (_path, init) => {
    expect(new Headers(init.headers).get('Idempotency-Key')).toBe(intent);
    return Response.json(
      { data: [{ b64_json: Buffer.from(png).toString('base64') }] },
      {
        headers: {
          'X-OneAster-Intent-ID': intent,
          'X-OneAster-Request-ID': 'request_original',
          Location: '/pg/requests/request_original',
          'X-OneAster-Reused': 'true',
          'Retry-After': '3',
        },
      },
    );
  });
  const result = await run(
    payload('nano-banana-pro', operations.image, {
      prompt: 'A blue bird',
      settings: { aspectRatio: '1:1', resolution: '1K' },
    }),
    { 'Idempotency-Key': intent },
  );
  expect(result.headers.get('X-OneAster-Request-ID')).toBe('request_original');
  expect(result.headers.get('Location')).toBe('/pg/requests/request_original');
  expect(result.headers.get('X-OneAster-Reused')).toBe('true');
});

test('BFF forwards frozen original JSON bytes without normalizing whitespace or key order', async () => {
  const nativeBody =
    '{ "model":"nano-banana-pro", "prompt":"A blue bird", "n":1, "resolution":"1K", "aspect_ratio":"1:1", "response_format":"b64_json" }';
  mockGateway('nano-banana-pro', 'image-generation', (_path, init) => {
    expect(init.body).toBe(nativeBody);
    return Response.json({ data: [{ b64_json: Buffer.from(png).toString('base64') }] });
  });
  const result = await run(
    payload('nano-banana-pro', operations.image, {
      prompt: 'A blue bird',
      settings: { aspectRatio: '1:1', resolution: '1K' },
      nativeBody,
    }),
    { 'Idempotency-Key': intent },
  );
  expect(result.status).toBe(200);
});

test('lost video receipt is recovered from its original task without a second generation', async () => {
  const { recoverPlayground } = await import('../service/recovery.server');
  let generated = 0;
  mockGateway('runway', 'openai-video', (path) => {
    if (path === '/pg/videos') generated++;
    expect(path).toBe(`/pg/requests/by-intent`);
    return Response.json({
      request_id: 'request_original',
      request_path: '/pg/videos',
      result_available: true,
      status: 'completed',
      billing_state: 'unknown',
      charge_quota: null,
      retry_allowed: false,
      task_status_url: '/pg/videos/video_original',
      response: {
        status: 200,
        content_type: 'application/json',
        body: '{"id":"video_original","status":"queued"}',
        complete: true,
      },
    });
  });
  const { access } = await import('./gateway-fixture');
  const response = await recoverPlayground(
    new Request(`https://oneaster.example/api/playground?intent=${intent}&model=runway&result=1`),
    access,
    new Headers(),
  );
  expect(response.status).toBe(202);
  expect(await response.json()).toMatchObject({
    taskId: 'video_original',
    proof: expect.any(String),
  });
  expect(generated).toBe(0);
});

test.each(['running', 'interrupted', 'unknown'])(
  'recovery of %s preserves original evidence and nullable charge without restarting',
  async (status) => {
    const { recoverPlayground } = await import('../service/recovery.server');
    mockGateway('demo/chat', 'openai', (path) => {
      expect(path).toBe('/pg/requests/by-intent');
      return Response.json({
        request_id: 'request_original',
        request_path: '/pg/chat/completions',
        result_available: false,
        status,
        billing_state: 'unknown',
        charge_quota: null,
        retry_allowed: false,
        response: { status: 200, content_type: 'text/event-stream', body: '', complete: false },
      });
    });
    const { access } = await import('./gateway-fixture');
    const response = await recoverPlayground(
      new Request(`https://oneaster.example/api/playground?intent=${intent}&model=demo%2Fchat`),
      access,
      new Headers(),
    );
    expect(await response.json()).toMatchObject({
      status,
      charge_quota: null,
      billing_state: 'unknown',
      retry_allowed: false,
    });
  },
);

test('stream headers retain stable request ID before the first assistant delta', async () => {
  mockGateway('demo/chat', 'openai', (_path, init) => {
    expect(new Headers(init.headers).get('Idempotency-Key')).toBe(intent);
    return new Response(
      'data: {"id":"chat_original","choices":[{"index":0,"delta":{"content":"Recovered"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      {
        headers: {
          'Content-Type': 'text/event-stream',
          'X-OneAster-Request-ID': 'request_chat',
          'X-OneAster-Intent-ID': intent,
        },
      },
    );
  });
  const response = await run(
    payload('demo/chat', operations.chat, { messages: [{ role: 'user', content: 'Hello' }] }),
    { 'Idempotency-Key': intent },
  );
  expect(response.headers.get('X-OneAster-Request-ID')).toBe('request_chat');
  expect(await response.text()).toContain('Recovered');
});

test('saved SSE is parsed as the original protocol string while incomplete output stays marked incomplete', async () => {
  const { recoverPlayground } = await import('../service/recovery.server');
  const { access } = await import('./gateway-fixture');
  mockGateway('demo/chat', 'openai', (path) => {
    expect(path).toBe('/pg/requests/request_chat');
    return Response.json({
      request_id: 'request_chat',
      request_path: '/pg/chat/completions',
      result_available: true,
      status: 'interrupted',
      response: {
        status: 200,
        content_type: 'text/event-stream',
        body: 'data: {"id":"chat_original","choices":[{"index":0,"delta":{"content":"Partial original"},"finish_reason":null}]}\n\n',
        complete: false,
      },
    });
  });
  const response = await recoverPlayground(
    new Request(
      'https://oneaster.example/api/playground?request=request_chat&model=demo%2Fchat&result=1',
    ),
    access,
    new Headers(),
  );
  expect(response.headers.get('X-OneAster-Recovery-Complete')).toBe('false');
  const stream = await response.text();
  expect(stream).toContain('Partial original');
  expect(stream).not.toContain('response.body');
});

test('escaped gateway JSON can carry a saved SSE response within the native capture limit', async () => {
  const { recoverPlayground } = await import('../service/recovery.server');
  const { access } = await import('./gateway-fixture');
  const text = '<'.repeat(1_100_000);
  const body = `data: ${JSON.stringify({
    choices: [{ index: 0, delta: { content: text }, finish_reason: 'stop' }],
  })}\n\ndata: [DONE]\n\n`;
  const snapshot = JSON.stringify({
    request_id: 'request_chat',
    request_path: '/pg/chat/completions',
    status: 'completed',
    result_available: true,
    response: { status: 200, content_type: 'text/event-stream', body, complete: true },
  }).replaceAll('<', '\\u003c');
  mockGateway(
    'demo/chat',
    'openai',
    () => new Response(snapshot, { headers: { 'Content-Type': 'application/json' } }),
  );
  const url = 'https://oneaster.example/api/playground?request=request_chat&model=demo%2Fchat';
  const metadata = await recoverPlayground(new Request(url), access, new Headers());
  expect(await metadata.json()).toMatchObject({
    result_available: true,
    response: { complete: true },
  });
  const replay = await recoverPlayground(new Request(`${url}&result=1`), access, new Headers());
  expect(await replay.text()).toContain(text);
});

test('frozen native input cannot bypass validation by changing nested video metadata', async () => {
  const forward = vi.fn();
  mockGateway('runway', 'openai-video', forward);
  await expect(
    run(
      payload('runway', operations.video, {
        prompt: 'Scene',
        settings: {
          durationSeconds: 5,
          resolution: '720p',
          aspectRatio: '16:9',
          cameraFixed: true,
        },
        nativeBody:
          '{"model":"runway","prompt":"Scene","resolution":"720p","seconds":"5","aspect_ratio":"16:9","metadata":{"camera_fixed":false}}',
      }),
      { 'Idempotency-Key': intent },
    ),
  ).rejects.toMatchObject({ status: 400 });
  expect(forward).not.toHaveBeenCalled();
});

test('speech retains the original Playground intent and wallet authorization', async () => {
  mockGateway('voice/model', { endpoint: 'speech', speech: true }, (_path, init) => {
    expect(new Headers(init.headers).get('Idempotency-Key')).toBe(intent);
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer private-wallet-session');
    return new Response(Uint8Array.from(Buffer.from('49443304000000000000fffb9064', 'hex')), {
      headers: { 'Content-Type': 'audio/mpeg' },
    });
  });
  const response = await run(
    payload('voice/model', operations.speech, { prompt: 'Hello', settings: {} }),
    { 'Idempotency-Key': intent, 'X-OneAster-Inference-Key': 'sk-fixtureKey1234' },
  );
  expect(response.status).toBe(200);
});

test('assistant Markdown with leading and trailing newlines survives the next frozen chat turn', async () => {
  const { nativeRequest } = await import('../native-request');
  const messages = [
    { role: 'user', content: 'First question' },
    { role: 'assistant', content: '\n\n# Original Markdown\n\n' },
    { role: 'user', content: 'Follow up' },
  ];
  const input = payload('demo/chat', operations.chat, {
    messages,
    settings: { maxOutputTokens: 256 },
  });
  const nativeBody = nativeRequest({
    expectedModelId: 'demo/chat',
    operation: operations.chat,
    messages,
    settings: { maxOutputTokens: 256 },
  }).body;
  mockGateway('demo/chat', 'openai', (_path, init) => {
    expect(init.body).toBe(nativeBody);
    return new Response(
      'data: {"id":"chat","choices":[{"index":0,"delta":{"content":"Follow-up answer"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } },
    );
  });
  const response = await run({ ...input, nativeBody }, { 'Idempotency-Key': intent });
  expect(response.status).toBe(200);
  expect(await response.text()).toContain('Follow-up answer');
});

test.each([402, 409, 500, 501, 502, 503, 504])(
  'native chat HTTP %s stays actionable before creating the UI stream',
  async (status) => {
    mockGateway('demo/chat', 'openai', () =>
      Response.json(
        { error: { code: 'request_in_progress', message: 'Private provider details' } },
        {
          status,
          headers: {
            'X-OneAster-Request-ID': 'request_original',
            'Retry-After': '3',
            Location: '/pg/requests/request_original',
          },
        },
      ),
    );
    const response = await run(
      payload('demo/chat', operations.chat, {
        messages: [{ role: 'user', content: 'Original question' }],
      }),
      { 'Idempotency-Key': intent },
    );
    expect(response.status).toBe(status === 402 ? 503 : status);
    expect(response.headers.get('X-OneAster-Request-ID')).toBe('request_original');
    expect(response.headers.get('Location')).toBe('/pg/requests/request_original');
    expect(response.headers.get('Retry-After')).toBe('3');
    expect(await response.text()).not.toContain('Private provider details');
  },
);

test.each(
  (
    [
      [402, 'upstream_error', 'insufficient_quota', 503, 'unavailable'],
      [403, 'new_api_error', 'insufficient_user_quota', 403, 'balance'],
      [403, 'new_api_error', 'pre_consume_token_quota_failed', 403, 'keyQuota'],
    ] as const
  ).map(([status, type, code, expectedStatus, expectedCode]) => ({
    status,
    type,
    code,
    expectedStatus,
    expectedCode,
  })),
)(
  'saved HTTP $status/$code rejection keeps its safe classification during read-only recovery',
  async ({ status, type, code, expectedStatus, expectedCode }) => {
    const { recoverPlayground } = await import('../service/recovery.server');
    const { access } = await import('./gateway-fixture');
    const fetcher = vi.fn((url, init) => {
      expect(String(url)).toContain('/pg/requests/request_original');
      expect(init.method).not.toBe('POST');
      return Promise.resolve(
        Response.json({
          request_id: 'request_original',
          request_path: '/pg/chat/completions',
          status: 'failed',
          result_available: true,
          billing_state: 'unknown',
          charge_quota: null,
          retry_allowed: false,
          response: {
            status,
            content_type: 'application/json',
            body: JSON.stringify({ error: { type, code, message: 'PRIVATE_SUPPLIER_DETAILS' } }),
            complete: true,
          },
        }),
      );
    });
    vi.stubGlobal('fetch', fetcher);
    const response = await recoverPlayground(
      new Request(
        'https://oneaster.example/api/playground?request=request_original&model=demo&result=1',
      ),
      access,
      new Headers(),
    );
    expect(response.status).toBe(expectedStatus);
    expect(response.headers.get('X-OneAster-Playground-Error')).toBe(expectedCode);
    expect(response.headers.get('X-OneAster-Request-ID')).toBe('request_original');
    expect(response.headers.get('X-OneAster-Recovery-Complete')).toBe('true');
    expect(await response.json()).toEqual({ ok: false });
    expect(fetcher).toHaveBeenCalledTimes(1);
  },
);
