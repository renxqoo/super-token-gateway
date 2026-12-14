import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { operations } from '../contract';
import { mockGateway, mp3, payload, png, run, stubReceiptConfig } from './gateway-fixture';

beforeEach(stubReceiptConfig);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test('image batch retains every generated image instead of rejecting a multi-image result', async () => {
  mockGateway('nano-banana-pro', 'image-generation', () =>
    Response.json({
      data: [
        { b64_json: Buffer.from(png).toString('base64') },
        { b64_json: Buffer.from(png).toString('base64') },
      ],
    }),
  );
  const response = await run(
    payload('nano-banana-pro', operations.image, {
      prompt: 'Two views',
      settings: { resolution: '1K', aspectRatio: '1:1' },
    }),
  );
  expect(await response.json()).toEqual({
    items: [
      { type: 'image', mime_type: 'image/png', data: Buffer.from(png).toString('base64') },
      { type: 'image', mime_type: 'image/png', data: Buffer.from(png).toString('base64') },
    ],
  });
});

test('speech uses the authenticated wallet without a manually supplied inference key', async () => {
  mockGateway('voice/model', { endpoint: 'speech', speech: true }, (path, init) => {
    expect(path).toBe('/pg/audio/speech');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer private-wallet-session');
    return new Response(mp3, { headers: { 'Content-Type': 'audio/mpeg' } });
  });
  const response = await run(
    payload('voice/model', operations.speech, { prompt: 'Hello', settings: {} }),
  );
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(mp3);
});

test.each(['url', 'receipt', 'role', 'size_bytes'] as const)(
  'tampered reference %s cannot reach paid image execution',
  async (field) => {
    const { signedReference } = await import('./gateway-media-fixture');
    const reference = signedReference('nano-banana-pro', operations.edit);
    const replacements = {
      size_bytes: 71,
      role: 'first_frame',
      url: reference.url.replace('fixture', 'other'),
      receipt: `${reference.receipt}x`,
    };
    const corrupt = { ...reference, [field]: replacements[field] };
    const paid = vi.fn(() => Response.json({}));
    mockGateway('nano-banana-pro', 'image-generation', paid);
    await expect(
      run(
        payload('nano-banana-pro', operations.edit, {
          prompt: 'Edit',
          settings: { resolution: '1K', aspectRatio: '1:1' },
          references: [corrupt],
        }),
      ),
    ).rejects.toMatchObject({ status: field === 'role' ? 400 : 403 });
    expect(paid).not.toHaveBeenCalled();
  },
);

test.each(['expired', 'owner', 'model', 'operation', 'issuer'])(
  'a reference proof bound to another %s is rejected',
  async (variant) => {
    const { signedReference } = await import('./gateway-media-fixture');
    const { access, request, readPublication } = await import('./gateway-fixture');
    const { executePlayground } = await import('../service/execute.server');
    const reference = signedReference(
      variant === 'model' ? 'other/model' : 'nano-banana-pro',
      variant === 'operation' ? operations.animate : operations.edit,
    );
    if (variant === 'expired') {
      vi.useFakeTimers();
      vi.setSystemTime(Date.now() + 86_401_000);
    }
    try {
      mockGateway('nano-banana-pro', 'image-generation', () => {
        throw new Error('Paid request');
      });
      const identity = {
        ...access,
        user: {
          ...access.user,
          ...(variant === 'owner' ? { id: '43' } : {}),
          ...(variant === 'issuer' ? { issuer: 'https://other.example' } : {}),
        },
      };
      await expect(
        executePlayground(
          request(
            payload('nano-banana-pro', operations.edit, {
              prompt: 'Edit',
              settings: { resolution: '1K', aspectRatio: '1:1' },
              references: [reference],
            }),
          ),
          identity,
          { headers: new Headers(), readPublication },
        ),
      ).rejects.toMatchObject({ status: 403 });
    } finally {
      vi.useRealTimers();
    }
  },
);

test('a changed frozen native image URL is rejected before Core preflight', async () => {
  const { signedReference } = await import('./gateway-media-fixture');
  const { nativeRequest } = await import('../native-request');
  const references = [signedReference('nano-banana-pro', operations.edit)];
  const input = {
    expectedModelId: 'nano-banana-pro',
    operation: operations.edit,
    prompt: 'Edit',
    settings: { resolution: '1K', aspectRatio: '1:1' },
    references,
  };
  const native = nativeRequest(input);
  const paid = vi.fn();
  vi.stubGlobal('fetch', paid);
  await expect(
    run(
      payload('nano-banana-pro', operations.edit, {
        ...input,
        nativeBody: native.body.replace('fixture.png', 'replacement.png'),
      }),
    ),
  ).rejects.toMatchObject({ status: 400 });
  expect(paid).not.toHaveBeenCalled();
});

test('unsupported last-frame capability leaves first-frame video usable and blocks only the last-frame request', async () => {
  const { signedReference } = await import('./gateway-media-fixture');
  const first = signedReference('runway', operations.animate, {
    name: 'first',
    role: 'first_frame',
  });
  const last = signedReference('runway', operations.animate, { name: 'last', role: 'last_frame' });
  let submissions = 0;
  mockGateway('runway', 'openai-video', (path) => {
    if (path === '/pg/capabilities') return new Response(null, { status: 404 });
    submissions += 1;
    return Response.json({ id: 'first_only', status: 'queued' });
  });
  const input = {
    prompt: 'Animate',
    settings: { resolution: '720p', durationSeconds: 5 },
    references: [first],
  };
  expect((await run(payload('runway', operations.animate, input))).status).toBe(202);
  await expect(
    run(payload('runway', operations.animate, { ...input, references: [first, last] })),
  ).rejects.toMatchObject({ status: 422 });
  expect(submissions).toBe(1);
});

test('recovery metadata never exposes saved provider URLs or arbitrary Core fields', async () => {
  const { recoverPlayground } = await import('../service/recovery.server');
  const { access } = await import('./gateway-fixture');
  mockGateway('nano-banana-pro', 'image-generation', () =>
    Response.json({
      request_id: 'request_safe',
      request_path: '/pg/images/generations',
      status: 'completed',
      result_available: true,
      private_data: 'private-core-secret',
      response: {
        status: 200,
        content_type: 'application/json',
        complete: true,
        body: JSON.stringify({
          data: [{ url: 'https://provider.example/private.png' }],
          private_data: 'provider-secret',
        }),
      },
    }),
  );
  const response = await recoverPlayground(
    new Request('https://oneaster.example/api/playground?intent=original&model=nano-banana-pro'),
    access,
    new Headers(),
  );
  const data = await response.json();
  expect(data).toMatchObject({
    request_id: 'request_safe',
    result_available: true,
    response: { status: 200, content_type: 'application/json', complete: true },
  });
  expect(data.response).not.toHaveProperty('body');
  expect(JSON.stringify(data)).not.toMatch(/private|provider|secret/);
});

test('only an explicitly accepted Core error status can be safely inspected by a trusted consumer', async () => {
  const { createCore } = await import('../service/core.server');
  const { access } = await import('./gateway-fixture');
  const fetcher = vi.fn(() =>
    Promise.resolve(Response.json({ error: { code: 'generation_not_found' } }, { status: 404 })),
  );
  const response = await createCore(access, new AbortController().signal, {
    fetcher,
    acceptStatuses: [404, 429],
  }).request('/oneaster/v1/playground/generations/missing');
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: { code: 'generation_not_found' } });
  await expect(
    createCore(access, new AbortController().signal, { fetcher }).request(
      '/oneaster/v1/playground/generations/missing',
    ),
  ).rejects.toMatchObject({ status: 404 });
});

test('multi-megabyte canonical base64 image output decodes within the media limit', async () => {
  const { decodeBase64 } = await import('../service/media-result.server');
  const original = Buffer.alloc(3 * 1024 * 1024, 19);
  expect(Buffer.compare(Buffer.from(decodeBase64(original.toString('base64'))), original)).toBe(0);
  expect(() => decodeBase64('aGVsbG8=ignored')).toThrow('Playground request failed');
});

test.each(['/pg/images/generations', '/pg/images/edits'])(
  'refresh recovers the saved %s image instead of treating its task as audio',
  async (requestPath) => {
    const { recoverPlayground } = await import('../service/recovery.server');
    const { access } = await import('./gateway-fixture');
    const transport = mockGateway('nano-banana-pro', 'image-generation', (path) => {
      expect(path).toBe('/pg/requests/request_image');
      return Response.json({
        request_id: 'request_image',
        request_path: requestPath,
        status: 'completed',
        result_available: true,
        billing_state: 'settled',
        charge_quota: 42,
        task_id: 'task_image',
        task_status: 'SUCCESS',
        task_status_url: '/pg/tasks/task_image',
        response: {
          status: 200,
          content_type: 'application/json',
          complete: true,
          body: JSON.stringify({ data: [{ b64_json: Buffer.from(png).toString('base64') }] }),
        },
      });
    });
    const response = await recoverPlayground(
      new Request(
        'https://oneaster.example/api/playground?request=request_image&model=nano-banana-pro&result=1',
      ),
      access,
      new Headers(),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('image/png');
    expect(response.headers.get('X-OneAster-Recovery-Complete')).toBe('true');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(png);
    expect(transport).toHaveBeenCalledTimes(1);
  },
);
