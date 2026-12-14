import { APICallError } from 'ai';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { generationTimeoutMs } from '../../../lib/generation-deadlines';
import { operations } from '../contract';
import { executePlayground } from '../service/execute.server';
import { signedReference } from './gateway-media-fixture';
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

function imageInput(extra: object = {}) {
  return payload('nano-banana-pro', operations.image, {
    prompt: 'Three views',
    settings: { resolution: '1K', aspectRatio: '1:1' },
    ...extra,
  });
}

test('SDK image results retain every PNG, JPEG and WebP in Core order despite native n=1', async () => {
  const jpeg = Uint8Array.from([255, 216, 255, 224, 0, 16]);
  const webp = new TextEncoder().encode('RIFF0000WEBP');
  const paid = vi.fn((_path: string, init: RequestInit) => {
    expect(jsonBody(init)).toMatchObject({ n: 1 });
    return Response.json({
      data: [png, jpeg, webp].map((bytes) => ({ b64_json: Buffer.from(bytes).toString('base64') })),
    });
  });
  mockGateway('nano-banana-pro', 'image-generation', paid);
  const response = await run(imageInput());
  expect(await response.json()).toEqual({
    items: [
      { type: 'image', mime_type: 'image/png', data: Buffer.from(png).toString('base64') },
      { type: 'image', mime_type: 'image/jpeg', data: Buffer.from(jpeg).toString('base64') },
      { type: 'image', mime_type: 'image/webp', data: Buffer.from(webp).toString('base64') },
    ],
  });
  expect(paid).toHaveBeenCalledOnce();
});

test('SDK image editing preserves frozen bytes, reference order, wallet and original intent', async () => {
  const references = [
    signedReference('nano-banana-pro', operations.edit, { name: 'first' }),
    signedReference('nano-banana-pro', operations.edit, { name: 'second' }),
  ];
  const nativeBody = `{ "model":"nano-banana-pro", "prompt":"Combine", "n":1, "resolution":"1K", "aspect_ratio":"1:1", "response_format":"b64_json", "image":${JSON.stringify(references.map(({ url }) => url))} }`;
  const paid = vi.fn((path: string, init: RequestInit) => {
    expect(path).toBe('/pg/images/edits');
    expect(init.body).toBe(nativeBody);
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer private-wallet-session');
    expect(new Headers(init.headers).get('Idempotency-Key')).toBe('image-sdk-original');
    return Response.json({ data: [{ b64_json: Buffer.from(png).toString('base64') }] });
  });
  mockGateway('nano-banana-pro', 'image-generation', paid);
  const response = await run(
    imageInput({ operation: operations.edit, prompt: 'Combine', references, nativeBody }),
    { 'Idempotency-Key': 'image-sdk-original' },
  );
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(png);
  expect(paid).toHaveBeenCalledOnce();
});

test.each([429, 503])(
  'SDK paid image HTTP %s is attempted once and retains recovery headers',
  async (status) => {
    const cancel = vi.fn();
    const paid = vi.fn(
      () =>
        new Response(new ReadableStream({ cancel }), {
          status,
          headers: {
            'X-OneAster-Intent-ID': 'image-sdk-original',
            'X-OneAster-Request-ID': 'request_image_sdk',
            Location: '/pg/requests/request_image_sdk',
            'Retry-After': '3',
          },
        }),
    );
    mockGateway('nano-banana-pro', 'image-generation', paid);
    const headers = new Headers();
    await expect(
      executePlayground(request(imageInput()), access, { headers, readPublication }),
    ).rejects.toMatchObject({ status });
    expect(paid).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
    expect(headers.get('X-OneAster-Intent-ID')).toBe('image-sdk-original');
    expect(headers.get('X-OneAster-Request-ID')).toBe('request_image_sdk');
    expect(headers.get('Location')).toBe('/pg/requests/request_image_sdk');
    expect(headers.get('Retry-After')).toBe('3');
  },
);

test.each([429, 503])(
  'SDK must not retry a retryable paid image transport error with status %s',
  async (statusCode) => {
    const error = new APICallError({
      message: 'Transport failure',
      url: 'https://core.example/gateway-test/pg/images/generations',
      requestBodyValues: {},
      statusCode,
      isRetryable: true,
      responseHeaders: { 'retry-after-ms': '0', 'x-oneaster-request-id': 'original_error' },
    });
    const paid = vi.fn(() => {
      throw error;
    });
    mockGateway('nano-banana-pro', 'image-generation', paid);
    await expect(run(imageInput())).rejects.toBe(error);
    expect(paid).toHaveBeenCalledOnce();
  },
);

test('aborting the browser request leaves the paid image response running', async () => {
  const controller = new AbortController();
  const cancel = vi.fn();
  const started = Promise.withResolvers<AbortSignal>();
  const upstream = Promise.withResolvers<Response>();
  const paid = vi.fn((_path: string, init: RequestInit) => {
    if (!init.signal) throw new Error('Missing submission signal');
    init.signal.addEventListener('abort', cancel, { once: true });
    started.resolve(init.signal);
    return upstream.promise;
  });
  mockGateway('nano-banana-pro', 'image-generation', paid);
  const result = run(imageInput(), undefined, controller.signal);
  const upstreamSignal = await started.promise;
  controller.abort();
  upstream.resolve(Response.json({ data: [{ b64_json: Buffer.from(png).toString('base64') }] }));
  const response = await result.catch(() => null);
  expect(upstreamSignal.aborted).toBe(false);
  expect(cancel).not.toHaveBeenCalled();
  expect(response && new Uint8Array(await response.arrayBuffer())).toEqual(png);
  expect(paid).toHaveBeenCalledOnce();
});

test('the server deadline still releases a stalled image submission after the browser leaves', async () => {
  const browser = new AbortController();
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
    ms === generationTimeoutMs ? deadline.signal : timeout(ms),
  );
  const started = Promise.withResolvers<AbortSignal>();
  mockGateway('nano-banana-pro', 'image-generation', (_path, init) => {
    const { signal } = init;
    if (!signal) throw new Error('Missing submission signal');
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      started.resolve(signal);
    });
  });
  const reason = new DOMException('Server deadline elapsed', 'TimeoutError');
  const result = expect(run(imageInput(), undefined, browser.signal)).rejects.toBe(reason);
  const signal = await started.promise;
  browser.abort();
  expect(signal.aborted).toBe(false);
  deadline.abort(reason);
  await result;
});

test.each([
  { symptom: 'empty batch', data: [] },
  {
    symptom: 'more than 32 images',
    data: Array.from({ length: 33 }, () => ({ b64_json: Buffer.from(png).toString('base64') })),
  },
  {
    symptom: 'unsupported image magic',
    data: [{ b64_json: Buffer.from('<svg>unsafe</svg>').toString('base64') }],
  },
  { symptom: 'unapproved source host', data: [{ url: 'https://private.example/image.png' }] },
])('SDK rejects $symptom from Core', async ({ data }) => {
  const paid = vi.fn(() => Response.json({ data }));
  mockGateway('nano-banana-pro', 'image-generation', paid);
  await expect(run(imageInput())).rejects.toMatchObject({ status: 502 });
  expect(paid).toHaveBeenCalledOnce();
});
