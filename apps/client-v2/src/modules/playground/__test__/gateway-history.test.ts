import { expect, test, vi } from 'vitest';
import { readPlaygroundHistory } from '../service/history.server';
import {
  access,
  fetchURL,
  generation,
  runHistory,
  serviceRequest,
  summary,
} from './history-fixture';

test('history with a slash model ID remains readable through all archived content URLs', async () => {
  const first = summary();
  const second = {
    ...first.artifacts[0],
    key: 'image-1',
    content_url: first.artifacts[0].content_url?.replaceAll('image-0', 'image-1') ?? null,
  };
  const fetcher = vi.fn<typeof fetch>().mockImplementation((url, init) => {
    const target = new URL(fetchURL(url));
    expect(target.origin).toBe('https://core.example');
    expect(target.pathname).toBe('/gateway/pg/generations');
    expect(Object.fromEntries(target.searchParams)).toEqual({
      model: 'vendor/model',
      kind: 'image',
      source: 'playground',
      limit: '20',
    });
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer private-token');
    expect(init).toMatchObject({ cache: 'no-store', credentials: 'omit', redirect: 'manual' });
    expect(init?.method ?? 'GET').toBe('GET');
    expect(init?.body).toBeUndefined();
    return Promise.resolve(
      Response.json({
        items: [{ ...first, artifacts: [...first.artifacts, second] }],
        next_cursor: 'opaque_cursor',
      }),
    );
  });
  const response = await runHistory(fetcher);
  const page = await response.json();
  expect(page.next_cursor).toBe('opaque_cursor');
  expect(page.items[0].artifacts.map((item: { content_url: string }) => item.content_url)).toEqual([
    '/api/playground/generations/request_1/assets/image-0/content?locale=en&modelSlug=sample-model&expectedModelId=vendor%2Fmodel&kind=image',
    '/api/playground/generations/request_1/assets/image-1/content?locale=en&modelSlug=sample-model&expectedModelId=vendor%2Fmodel&kind=image',
  ]);
  expect(JSON.stringify(page)).not.toContain('private-token');
  expect(JSON.stringify(page)).not.toContain('/pg/');
});

test('a legitimate empty page remains a ready empty history and opaque cursors are forwarded exactly', async () => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation((url) => {
    expect(new URL(fetchURL(url)).searchParams.get('cursor')).toBe('cursor+/=~');
    return Promise.resolve(Response.json({ items: [], next_cursor: null }));
  });
  const response = await runHistory(
    fetcher,
    {},
    serviceRequest('&cursor=cursor%2B%2F%3D~&limit=1'),
  );
  expect(await response.json()).toEqual({ items: [], next_cursor: null });
});

test.each([
  '&owner=43',
  '&source=api',
  '&kind=audio',
  '&locale=en',
  '&limit=0',
  '&limit=51',
  '&limit=01',
  '&cursor=',
  '&cursor=%0A',
  '&url=https://evil.example',
])('invalid or duplicate query %s is rejected before any upstream read', async (query) => {
  const fetcher = vi.fn<typeof fetch>();
  await expect(runHistory(fetcher, {}, serviceRequest(query))).rejects.toMatchObject({
    status: 400,
  });
  expect(fetcher).not.toHaveBeenCalled();
});

test.each([404, 405, 501, 502, 503, 504, 401, 403])(
  'an upstream HTTP %s failure never becomes an empty success',
  async (status) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('private provider error', { status }));
    await expect(runHistory(fetcher)).rejects.toMatchObject({
      status: [401, 403].includes(status) ? status : 503,
    });
  },
);

test('a transport failure remains a failed read instead of an empty page', async () => {
  await expect(
    runHistory(vi.fn<typeof fetch>().mockRejectedValue(new TypeError('network'))),
  ).rejects.toMatchObject({ status: 503, code: 'playground_history_unavailable' });
});

test.each([
  { model: 'other/model' },
  { kind: 'audio' },
  { source: 'api' },
  { request_id: 'another' },
  { operation: 'video.text-to-video' },
  { prompt_excerpt: 'x'.repeat(201) },
  { private_data: 'provider-secret' },
  { artifacts: [{ ...summary().artifacts[0], type: 'audio' }] },
  { failure: { code: 'provider-secret', message: 'provider-secret' } },
])('a mismatched or unsafe generation %j is rejected', async (change) => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ items: [{ ...summary(), ...change }], next_cursor: null }));
  await expect(runHistory(fetcher)).rejects.toMatchObject({ status: 503 });
});

test.each([
  { items: [summary(), summary()], next_cursor: null },
  {
    items: [summary(), { ...summary(), id: 'request_2', request_id: 'request_2' }],
    next_cursor: null,
  },
])('duplicate IDs and pages larger than their requested limit fail validation', async (page) => {
  await expect(
    runHistory(
      vi.fn<typeof fetch>().mockResolvedValue(Response.json(page)),
      {},
      serviceRequest('&limit=1'),
    ),
  ).rejects.toMatchObject({ status: 503 });
});

test('nullable and Unicode prompt excerpts remain valid and failure messages are projected safely', async () => {
  for (const prompt_excerpt of [null, '😀'.repeat(200)]) {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        items: [
          summary({
            prompt_excerpt,
            failure: {
              code: 'generation_failed',
              message: 'https://private.example?token=secret receipt=secret',
            },
          }),
        ],
        next_cursor: null,
      }),
    );
    const response = await runHistory(fetcher);
    const page = await response.json();
    expect(page.items[0].prompt_excerpt).toBe(prompt_excerpt);
    expect(page.items[0].failure).toEqual({
      code: 'generation_failed',
      message: 'Generation failed',
    });
    expect(JSON.stringify(page)).not.toContain('secret');
  }
});

test.each([
  new Response('<html>not deployed</html>', { headers: { 'Content-Type': 'text/html' } }),
  new Response('{', { headers: { 'Content-Type': 'application/json' } }),
  new Response(new Uint8Array([255]), { headers: { 'Content-Type': 'application/json' } }),
  new Response('{}', { headers: { 'Content-Type': 'application/json', 'Content-Length': '1' } }),
  new Response('{}', {
    headers: { 'Content-Type': 'application/json', 'Content-Length': '1048577' },
  }),
])('non-JSON, invalid encoding and oversized/mismatched bodies fail safely', async (response) => {
  await expect(runHistory(vi.fn<typeof fetch>().mockResolvedValue(response))).rejects.toMatchObject(
    { status: 503 },
  );
});

test.each([
  { modelId: 'changed', modelKind: 'image', status: 409 },
  { modelId: 'vendor/model', modelKind: 'video', status: 422 },
])(
  'publication changes are rejected before history is queried: %j',
  async ({ status, ...model }) => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(
      readPlaygroundHistory(serviceRequest(), access, {
        headers: new Headers(),
        fetcher,
        readModel: vi.fn().mockResolvedValue(model),
      }),
    ).rejects.toMatchObject({ status });
    expect(fetcher).not.toHaveBeenCalled();
  },
);

test('details restore complete input without projecting an upstream URL or receipt', async () => {
  const detail = generation({
    operation: 'image.edit',
    input: {
      prompt: '  Original complete prompt\n',
      settings: { n: 0, generate_audio: false },
      reference_assets: [
        {
          key: 'ref-0',
          role: 'reference',
          index: 0,
          name: 'reference.png',
          mime_type: 'image/png',
          content_url:
            '/pg/generations/request_1/assets/ref-0/content?model=vendor%2Fmodel&kind=image&source=playground',
          availability: 'available',
          expires_at: null,
        },
        {
          key: 'ref-1',
          role: 'reference',
          index: 1,
          name: 'expired.png',
          mime_type: 'image/png',
          content_url: null,
          availability: 'expired',
          expires_at: 1,
        },
      ],
    },
  });
  const response = await runHistory(
    vi.fn<typeof fetch>().mockResolvedValue(Response.json(detail)),
    { generationId: 'request_1' },
  );
  const result = await response.json();
  expect(result.input.prompt).toBe('  Original complete prompt\n');
  expect(result.input.settings).toEqual({ n: 0, generate_audio: false });
  expect(result.input.reference_assets[0].content_url).toContain('/api/playground/generations/');
  expect(result.input.reference_assets[1]).toMatchObject({
    availability: 'expired',
    index: 1,
    content_url: null,
  });
});

test.each([
  { input_available: false },
  { input: { prompt: 'x', settings: { receipt: 'secret' }, reference_assets: [] } },
  {
    input: {
      prompt: 'x',
      settings: {},
      reference_assets: [
        {
          key: 'ref',
          role: 'reference',
          index: 1,
          name: 'a',
          mime_type: 'image/png',
          content_url: null,
          availability: 'expired',
          expires_at: 1,
        },
      ],
    },
  },
])('inconsistent or unsafe input snapshots fail validation: %j', async (change) => {
  await expect(
    runHistory(
      vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ...generation(), ...change })),
      { generationId: 'request_1' },
    ),
  ).rejects.toMatchObject({ status: 503 });
});
