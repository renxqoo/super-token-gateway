import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { operations } from '../contract';
import { uploadPlaygroundReference } from '../service/reference-upload.server';
import { validateUploadedReference } from '../service/reference-proof.server';
import { access, mockGateway, png, readPublication, stubReceiptConfig } from './gateway-fixture';

beforeEach(stubReceiptConfig);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
function upload(file = new File([png], 'file.png', { type: 'image/png' }), extra: object = {}) {
  const form = new FormData();
  form.set(
    'payload',
    JSON.stringify({
      locale: 'en',
      modelSlug: 'nano-banana-pro',
      expectedModelId: 'nano-banana-pro',
      operation: operations.edit,
      role: 'reference',
      ...extra,
    }),
  );
  form.set('reference', file);
  return uploadPlaygroundReference(
    new Request('https://oneaster.example/api/playground/references', {
      method: 'POST',
      body: form,
    }),
    access,
    { headers: new Headers(), readPublication },
  );
}
function upstreamReference(clockOffsetSeconds = 0) {
  const fields = {
    v: 1,
    url: 'https://tempfile.redpandaai.co/oneaster/references/uploaded.png',
    mime_type: 'image/png',
    size_bytes: 70,
    width: 1,
    height: 1,
    expires_at: Math.floor(Date.now() / 1000) + 86400 + clockOffsetSeconds,
  };
  return {
    ...fields,
    receipt: `${Buffer.from(JSON.stringify(fields)).toString('base64url')}.${'a'.repeat(64)}`,
    expires_in_seconds: 86400,
  };
}
function uploadGateway(data = upstreamReference(), enabled = true) {
  return mockGateway('nano-banana-pro', 'image-generation', (path, init) => {
    if (path === '/oneaster/v1/media/capabilities')
      return Response.json({
        data: {
          enabled,
          types: ['image/png'],
          max_bytes: { 'image/png': 8388608 },
          expires_in_seconds: 86400,
        },
      });
    expect(path).toBe('/oneaster/v1/media/references');
    expect(new Headers(init.headers).get('content-type')).toBe('image/png');
    expect(init.body).toBeInstanceOf(Uint8Array);
    expect(init.body).toEqual(png);
    expect(new Headers(init.headers).has('Idempotency-Key')).toBe(false);
    return Response.json({ data }, { status: 201 });
  });
}

test('upload checks publication and catalog before native PNG bytes and returns an owner-bound proof', async () => {
  const transport = uploadGateway();
  const response = await upload();
  expect(response.status).toBe(201);
  const result = await response.json();
  expect(result.reference).toMatchObject({
    role: 'reference',
    mime_type: 'image/png',
    width: 1,
    height: 1,
    proof: expect.any(String),
  });
  validateUploadedReference(
    access,
    { model: 'nano-banana-pro', operation: operations.edit },
    result.reference,
  );
  expect(transport.mock.calls.map(([url]) => url.pathname.replace('/gateway-test', ''))).toEqual([
    '/oneaster/v1/model-catalog/detail',
    '/oneaster/v1/media/capabilities',
    '/oneaster/v1/media/references',
  ]);
  expect(JSON.stringify(result)).not.toContain(access.accessToken);
});

test('disabled uploads never forward the file to the Core upload endpoint', async () => {
  const transport = uploadGateway(upstreamReference(), false);
  await expect(upload()).rejects.toMatchObject({ status: 422 });
  expect(transport.mock.calls).toHaveLength(2);
});

test.each([
  { offset: 180, expiresAt: 1_800_086_400 },
  { offset: -60, expiresAt: 1_800_086_340 },
])(
  'clock offset $offset allows upload without extending the proof past either expiry',
  async ({ offset, expiresAt }) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    const upstream = upstreamReference(offset);
    uploadGateway(upstream);
    const response = await upload();
    expect(response.status).toBe(201);
    const { reference } = await response.json();
    expect(reference).toMatchObject({ expires_at: expiresAt, receipt: upstream.receipt });
    const binding = { model: 'nano-banana-pro', operation: operations.edit };
    validateUploadedReference(access, binding, reference);
    clock.mockReturnValue(expiresAt * 1000);
    expect(() => validateUploadedReference(access, binding, reference)).toThrow();
  },
);

test('a receipt that is already expired is rejected', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
  uploadGateway(upstreamReference(-86400));
  await expect(upload()).rejects.toMatchObject({ status: 502 });
});

test('Core receipt fields cannot disagree with the Core upload body', async () => {
  uploadGateway({ ...upstreamReference(), width: 2 });
  await expect(upload()).rejects.toMatchObject({ status: 502 });
});

test.each([
  new File(['<html>not PNG</html>'], 'file.png', { type: 'image/png' }),
  new File([png.slice(0, 33)], 'file.png', { type: 'image/png' }),
  new File([png], 'file.jpg', { type: 'image/jpeg' }),
])('invalid PNG bytes are rejected without upstream requests', async (file) => {
  const transport = vi.fn();
  vi.stubGlobal('fetch', transport);
  await expect(upload(file)).rejects.toMatchObject({ status: 415 });
  expect(transport).not.toHaveBeenCalled();
});

test('a reference role cannot be used to bypass publication or model identity', async () => {
  const transport = vi.fn();
  vi.stubGlobal('fetch', transport);
  await expect(upload(undefined, { expectedModelId: 'other/model' })).rejects.toMatchObject({
    status: 409,
  });
  expect(transport).not.toHaveBeenCalled();
});
