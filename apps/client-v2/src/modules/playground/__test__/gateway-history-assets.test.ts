import { expect, test, vi } from 'vitest';
import { maxMediaBytes } from '../contract';
import { readPlaygroundHistory } from '../service/history.server';
import { access, fetchURL, generation, runHistory, serviceRequest } from './history-fixture';

const assetRoute = { generationId: 'request_1', assetKey: 'image-0' };

test.each([
  'https://provider.example/file.png?token=secret',
  '//provider.example/file.png',
  '/pg/generations/another/assets/image-0/content?model=vendor%2Fmodel&kind=image&source=playground',
  '/pg/generations/request_1/assets/image-0/content?model=vendor%2Fother&kind=image&source=playground',
  '/pg/generations/request_1/assets/image-0/content?model=vendor%2Fmodel&kind=image&source=api',
  '/pg/generations/request_1/assets/image-0/content?model=vendor%2Fmodel&kind=image&source=playground&token=secret',
  '/pg/generations/request_1/assets/image-0/content?model=vendor%2Fmodel&kind=image&source=playground&kind=image',
  '/pg/invalid/../generations/request_1/assets/image-0/content?model=vendor%2Fmodel&kind=image&source=playground',
  '/pg/generations/request_1/assets/%69mage-0/content?model=vendor%2Fmodel&kind=image&source=playground',
  '/pg/tasks/not-owned/artifacts/image-0/content',
  '/pg/tasks/task_1/artifacts/image-0/content?token=secret',
])('untrusted asset URL %s cannot become a proxy request', async (content_url) => {
  const detail = generation();
  detail.artifacts[0].content_url = content_url;
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(detail));
  await expect(runHistory(fetcher, assetRoute)).rejects.toMatchObject({ status: 503 });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test('asset download reauthorizes by rereading detail and fetches only its validated path', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(generation()))
    .mockResolvedValueOnce(
      new Response(new Uint8Array([1, 2, 3]), {
        headers: { 'Content-Type': 'image/png', 'Content-Length': '3' },
      }),
    );
  const response = await runHistory(fetcher, assetRoute);
  expect(fetcher.mock.calls.map(([url]) => new URL(fetchURL(url)).pathname)).toEqual([
    '/gateway/pg/generations/request_1',
    '/gateway/pg/generations/request_1/assets/image-0/content',
  ]);
  expect(new URL(fetchURL(fetcher.mock.calls[1][0])).searchParams.get('model')).toBe(
    'vendor/model',
  );
  expect(Array.from(new Uint8Array(await response.arrayBuffer()))).toEqual([1, 2, 3]);
  expect(response.headers.get('Content-Security-Policy')).toContain('sandbox');
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
});

test.each(['expired', 'pending', 'unavailable', 'failed'] as const)(
  'asset availability %s stops before content is fetched',
  async (availability) => {
    const detail = generation();
    detail.artifacts[0] = { ...detail.artifacts[0], availability, content_url: null };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(detail));
    await expect(runHistory(fetcher, assetRoute)).rejects.toMatchObject({
      status: { expired: 410, pending: 409, unavailable: 503, failed: 404 }[availability],
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  },
);

test('a missing asset and an expired available asset never trigger a content read', async () => {
  const detail = generation();
  detail.artifacts[0].expires_at = 1;
  for (const route of [assetRoute, { ...assetRoute, assetKey: 'absent' }]) {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(detail));
    await expect(runHistory(fetcher, route)).rejects.toMatchObject({
      status: route.assetKey === 'absent' ? 404 : 410,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  }
});

test.each(['bytes=3-1', 'bytes=-0', 'bytes=0-1,3-4', 'bytes=9007199254740992-', 'items=0-1'])(
  'malformed Range %s never reaches the content upstream',
  async (Range) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(generation()));
    await expect(
      runHistory(fetcher, assetRoute, serviceRequest('', { headers: { Range } })),
    ).rejects.toMatchObject({ status: 416 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  },
);

test.each(['GET', 'HEAD'])(
  'valid %s Range responses preserve bounded 206 semantics',
  async (method) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(generation()))
      .mockImplementationOnce((_url, init) => {
        expect(init?.method).toBe(method);
        expect(new Headers(init?.headers).get('range')).toBe('bytes=1-2');
        return Promise.resolve(
          new Response(method === 'HEAD' ? null : new Uint8Array([2, 3]), {
            status: 206,
            headers: {
              'Content-Type': 'image/png',
              'Content-Range': 'bytes 1-2/4',
              'Content-Length': '2',
              'Accept-Ranges': 'bytes',
            },
          }),
        );
      });
    const response = await runHistory(
      fetcher,
      assetRoute,
      serviceRequest('', { method, headers: { Range: 'bytes=1-2' } }),
    );
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('bytes 1-2/4');
    expect(response.headers.get('content-length')).toBe('2');
    expect(response.headers.get('accept-ranges')).toBe('bytes');
    expect((await response.arrayBuffer()).byteLength).toBe(method === 'HEAD' ? 0 : 2);
  },
);

test.each([
  { 'Content-Type': 'text/html' },
  { 'Content-Type': 'image/jpeg' },
  { 'Content-Type': 'image/png', 'Content-Length': String(maxMediaBytes + 1) },
  { 'Content-Type': 'image/png', 'Content-Length': '3' },
  { 'Content-Type': 'image/png', 'Content-Length': 'invalid' },
])('MIME/size mismatch is rejected before unsafe media is returned: %j', async (headers) => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(generation()))
    .mockResolvedValueOnce(
      new Response(new Uint8Array([1, 2]), {
        headers: new Headers(
          Object.entries(headers).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string',
          ),
        ),
      }),
    );
  await expect(runHistory(fetcher, assetRoute)).rejects.toMatchObject({ status: 503 });
});

test.each([
  'bytes 2-3/4',
  'bytes 1-3/4',
  'bytes 1-2/2',
  'bytes 1-2/*',
  'bytes 1-2/99999999999999999999',
])('incorrect Content-Range %s is rejected', async (contentRange) => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(generation()))
    .mockResolvedValueOnce(
      new Response(new Uint8Array([2, 3]), {
        status: 206,
        headers: { 'Content-Type': 'image/png', 'Content-Range': contentRange },
      }),
    );
  await expect(
    runHistory(fetcher, assetRoute, serviceRequest('', { headers: { Range: 'bytes=1-2' } })),
  ).rejects.toMatchObject({ status: 503 });
});

test('a validated task artifact is readable while another task path is rejected', async () => {
  const detail = generation({ task_id: 'task_1' });
  detail.artifacts[0].content_url = '/pg/tasks/task_1/artifacts/image-0/content';
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(detail))
    .mockResolvedValueOnce(
      new Response(new Uint8Array([1]), { headers: { 'Content-Type': 'image/png' } }),
    );
  expect((await runHistory(fetcher, assetRoute)).status).toBe(200);
  expect(fetchURL(fetcher.mock.calls[1][0])).toBe(
    'https://core.example/gateway/pg/tasks/task_1/artifacts/image-0/content',
  );
});

test('audio transcription text is returned as text and never disguised as audio', async () => {
  const detail = generation({
    kind: 'audio',
    operation: 'audio.transcribe',
    input: null,
    input_available: false,
  });
  detail.artifacts[0] = {
    ...detail.artifacts[0],
    key: 'transcript',
    type: 'text',
    mime_type: 'text/plain',
    content_url:
      '/pg/generations/request_1/assets/transcript/content?model=vendor%2Fmodel&kind=audio&source=playground',
  };
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(detail))
    .mockResolvedValueOnce(
      new Response('Original transcript', {
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      }),
    );
  const response = await readPlaygroundHistory(
    new Request(serviceRequest().url.replace('kind=image', 'kind=audio')),
    access,
    {
      headers: new Headers(),
      route: { generationId: 'request_1', assetKey: 'transcript' },
      fetcher,
      readModel: vi.fn().mockResolvedValue({
        modelId: 'vendor/model',
        modelKind: 'audio',
        category: { key: 'audio', name: 'audio', id: '00000000-0000-4000-8000-000000000517' },
      }),
    },
  );
  expect(response.headers.get('content-type')).toBe('text/plain');
  expect(await response.text()).toBe('Original transcript');
});

test('regression: persisted supplier CDN images remain readable from history without forwarding the wallet credential', async () => {
  const detail = generation();
  detail.artifacts[0] = {
    ...detail.artifacts[0],
    delivery: { url: 'https://supplier-cdn.example/image.png', hosts: ['supplier-cdn.example'] },
  };
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const cdn = vi.fn((_url: URL, init: RequestInit) => {
    expect(init.credentials).toBe('omit');
    expect(init.redirect).toBe('error');
    expect(new Headers(init.headers).has('Authorization')).toBe(false);
    return Promise.resolve(new Response(bytes, { headers: { 'Content-Type': 'image/png' } }));
  });
  vi.stubGlobal('fetch', cdn);
  try {
    const backend = vi.fn<typeof fetch>().mockResolvedValue(Response.json(detail));
    const response = await runHistory(backend, { generationId: detail.id, assetKey: 'image-0' });
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('image/png');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    expect(backend).toHaveBeenCalledOnce();
    expect(cdn).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

test.each(['image/gif', 'image/avif'])(
  'history CDN delivery keeps the existing %s format contract and performs HEAD without downloading a body',
  async (mime) => {
    const detail = generation();
    detail.artifacts[0] = {
      ...detail.artifacts[0],
      mime_type: mime,
      delivery: { url: 'https://supplier-cdn.example/asset', hosts: ['supplier-cdn.example'] },
    };
    const cdn = vi.fn((_url: URL, init: RequestInit) => {
      expect(init.method).toBe('HEAD');
      return Promise.resolve(
        new Response(null, { headers: { 'Content-Type': mime, 'Content-Length': '100' } }),
      );
    });
    vi.stubGlobal('fetch', cdn);
    try {
      const response = await runHistory(
        vi.fn<typeof fetch>().mockResolvedValue(Response.json(detail)),
        assetRoute,
        serviceRequest('', { method: 'HEAD' }),
      );
      expect(response.headers.get('Content-Type')).toBe(mime);
      expect(response.headers.get('Content-Length')).toBe('100');
      expect((await response.arrayBuffer()).byteLength).toBe(0);
      expect(cdn).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

test.each(['bytes=3-1', 'bytes=-0'])(
  'an invalid CDN history range %s fails before any supplier read',
  async (Range) => {
    const detail = generation();
    detail.artifacts[0] = {
      ...detail.artifacts[0],
      delivery: { url: 'https://supplier-cdn.example/image.png', hosts: ['supplier-cdn.example'] },
    };
    const cdn = vi.fn();
    vi.stubGlobal('fetch', cdn);
    try {
      await expect(
        runHistory(
          vi.fn<typeof fetch>().mockResolvedValue(Response.json(detail)),
          assetRoute,
          serviceRequest('', { headers: { Range } }),
        ),
      ).rejects.toMatchObject({ status: 416 });
      expect(cdn).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

test.each([401, 403])(
  'regression: supplier CDN HTTP %s never becomes an account authentication failure',
  async (status) => {
    const detail = generation();
    detail.artifacts[0] = {
      ...detail.artifacts[0],
      delivery: { url: 'https://supplier-cdn.example/image.png', hosts: ['supplier-cdn.example'] },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('Private supplier failure', { status })),
    );
    try {
      await expect(
        runHistory(vi.fn<typeof fetch>().mockResolvedValue(Response.json(detail)), assetRoute),
      ).rejects.toMatchObject({ status: 503, code: 'generation_artifacts_unavailable' });
    } finally {
      vi.unstubAllGlobals();
    }
  },
);
