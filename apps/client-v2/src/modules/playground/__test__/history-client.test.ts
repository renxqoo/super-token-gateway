import { expect, test, vi } from 'vitest';
import {
  fetchPlaygroundGeneration,
  fetchPlaygroundHistory,
  fetchPlaygroundHistoryAsset,
} from '../history-client';
import { historyAssetPath } from '../history-contract';
import { maxMediaBytes } from '../contract';
import { fetchURL, generation, scope, summary } from './history-fixture';

const signal = () => new AbortController().signal;
function browserSummary() {
  const item = summary();
  item.artifacts[0].content_url = historyAssetPath(scope, item.id, item.artifacts[0].key);
  return item;
}

test('same-origin history reads send scope identity and never a generation POST', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ items: [browserSummary()], next_cursor: null }));
  expect((await fetchPlaygroundHistory(scope, { signal: signal(), fetcher })).items).toHaveLength(
    1,
  );
  const [[path, init]] = fetcher.mock.calls;
  expect(fetchURL(path)).toBe(
    '/api/playground/generations?locale=en&modelSlug=sample-model&expectedModelId=vendor%2Fmodel&kind=image&limit=20',
  );
  expect(init).toMatchObject({
    method: 'GET',
    credentials: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
  });
  const headers = new Headers(init?.headers);
  expect(headers.get('X-OneAster-Owner-ID')).toBe('42');
  expect(headers.get('X-OneAster-Issuer')).toBe('https://core.example/gateway');
  expect(headers.get('Accept-Language')).toBe('en');
  expect(init?.body).toBeUndefined();
});

test.each([404, 405, 501, 503, 401, 403, 410])(
  'HTTP %s stays an error with a safe BFF error code',
  async (status) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('private error', {
        status,
        headers: { 'X-OneAster-Playground-Error': 'playground_history_unavailable' },
      }),
    );
    await expect(
      fetchPlaygroundHistory(scope, { signal: signal(), fetcher }),
    ).rejects.toMatchObject({ status, code: 'playground_history_unavailable' });
  },
);

test.each([
  { ...browserSummary(), model: 'another/model' },
  { ...browserSummary(), kind: 'video' },
  { ...browserSummary(), request_id: 'another_request' },
  { ...browserSummary(), artifacts: summary().artifacts },
  { ...browserSummary(), private_data: 'secret' },
])('unsafe or cross-scope browser payload is rejected: %j', async (item) => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ items: [item], next_cursor: null }));
  await expect(fetchPlaygroundHistory(scope, { signal: signal(), fetcher })).rejects.toMatchObject({
    status: 502,
  });
});

test('detail fetch validates ID and preserves the complete prompt and settings', async () => {
  const detail = { ...generation(), ...browserSummary() };
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(detail));
  expect(
    await fetchPlaygroundGeneration(scope, 'request_1', { signal: signal(), fetcher }),
  ).toEqual(detail);
  const [[path]] = fetcher.mock.calls;
  expect(fetchURL(path)).toContain('/request_1?locale=en');
  await expect(
    fetchPlaygroundGeneration(scope, '../other', { signal: signal(), fetcher }),
  ).rejects.toMatchObject({ status: 400 });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test('asset fetch returns an explicit MIME Blob through the same-origin scoped route', async () => {
  const {
    artifacts: [asset],
  } = browserSummary();
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    new Response(new Uint8Array([1, 2]), {
      headers: { 'Content-Type': 'image/png', 'Content-Length': '2' },
    }),
  );
  const blob = await fetchPlaygroundHistoryAsset(scope, 'request_1', {
    asset,
    signal: signal(),
    fetcher,
  });
  expect(blob.type).toBe('image/png');
  expect(blob.size).toBe(2);
  expect(fetcher.mock.calls[0][0]).toBe(asset.content_url);
});

test.each(['expired', 'pending', 'unavailable', 'failed'] as const)(
  'non-readable asset %s is rejected without fetching',
  async (availability) => {
    const asset = { ...browserSummary().artifacts[0], availability, content_url: null };
    const fetcher = vi.fn<typeof fetch>();
    await expect(
      fetchPlaygroundHistoryAsset(scope, 'request_1', { asset, signal: signal(), fetcher }),
    ).rejects.toMatchObject({
      status: { expired: 410, pending: 409, unavailable: 503, failed: 404 }[availability],
    });
    expect(fetcher).not.toHaveBeenCalled();
  },
);

test.each([
  { 'Content-Type': 'text/html' },
  { 'Content-Type': 'image/jpeg' },
  { 'Content-Type': 'image/png', 'Content-Length': String(maxMediaBytes + 1) },
  { 'Content-Type': 'image/png', 'Content-Length': '3' },
])('asset body MIME and length remain bounded: %j', async (headers) => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    new Response(new Uint8Array([1, 2]), {
      headers: new Headers(
        Object.entries(headers).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      ),
    }),
  );
  await expect(
    fetchPlaygroundHistoryAsset(scope, 'request_1', {
      asset: browserSummary().artifacts[0],
      signal: signal(),
      fetcher,
    }),
  ).rejects.toMatchObject({ status: 502 });
});

test('oversized streamed JSON is rejected and its reader is canceled', async () => {
  const cancel = vi.fn();
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(1024 * 1024 + 1));
    },
    cancel,
  });
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(body, { headers: { 'Content-Type': 'application/json' } }));
  await expect(fetchPlaygroundHistory(scope, { signal: signal(), fetcher })).rejects.toMatchObject({
    status: 502,
  });
  expect(cancel).toHaveBeenCalled();
});

test('canceling while a JSON body is pending cancels its stream and ignores later completion', async () => {
  const abort = new AbortController();
  const cancel = vi.fn();
  const body = new ReadableStream({ cancel });
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(body, { headers: { 'Content-Type': 'application/json' } }));
  const pending = fetchPlaygroundHistory(scope, { signal: abort.signal, fetcher });
  await vi.waitFor(() => expect(body.locked).toBe(true));
  abort.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(cancel).toHaveBeenCalledTimes(1);
});

test('transcription text assets return text Blobs rather than audio', async () => {
  const asset = {
    ...browserSummary().artifacts[0],
    type: 'text' as const,
    mime_type: 'text/plain',
  };
  const audioScope = { ...scope, kind: 'audio' as const };
  asset.content_url = historyAssetPath(audioScope, 'request_1', asset.key);
  const blob = await fetchPlaygroundHistoryAsset(audioScope, 'request_1', {
    asset,
    signal: signal(),
    fetcher: vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('Transcript', { headers: { 'Content-Type': 'text/plain' } })),
  });
  expect(blob.type).toBe('text/plain');
  expect(await blob.text()).toBe('Transcript');
});

test.each([
  ['12', 12],
  ['0', 0],
  ['Tue, 10 Nov 2026 00:00:20 GMT', 20],
  ['Mon, 09 Nov 2026 23:59:59 GMT', 0],
  ['-1', undefined],
  ['1.5', undefined],
  ['9007199254740992', undefined],
  ['not a date', undefined],
  ['2026-11-10T00:00:20Z', undefined],
  ['Wed, 10 Nov 2026 00:00:20 GMT', undefined],
] as const)(
  'a limited read preserves Retry-After %s and retries once only inside its budget',
  async (header, seconds) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-10T00:00:00Z'));
    try {
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response('safe error', { status: 429, headers: { 'Retry-After': header } }),
        );
      const checked = expect(
        fetchPlaygroundHistory(scope, { signal: signal(), fetcher }),
      ).rejects.toMatchObject({ status: 429, retryAfterSeconds: seconds });
      await vi.advanceTimersByTimeAsync(
        seconds !== undefined && seconds < 15 ? seconds * 1000 + 1 : 1,
      );
      await checked;
      expect(fetcher).toHaveBeenCalledTimes(seconds !== undefined && seconds < 15 ? 2 : 1);
      expect(fetcher.mock.calls[0][1]?.method).toBe('GET');
    } finally {
      vi.useRealTimers();
    }
  },
);

test('Retry-After is ignored for a non-limited history failure', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      new Response('safe error', { status: 503, headers: { 'Retry-After': '30' } }),
    );
  await expect(fetchPlaygroundHistory(scope, { signal: signal(), fetcher })).rejects.toMatchObject({
    status: 503,
    retryAfterSeconds: undefined,
  });
});

test.each([
  ['video', 'video.image-to-video', 'reference'],
  ['video', 'video.text-to-video', 'first_frame'],
  ['audio', 'audio.speech', 'audio_input'],
  ['audio', 'audio.music', 'audio_input'],
] as const)(
  'a browser detail cannot reuse the invalid %s operation %s role %s',
  async (kind, operation, role) => {
    const detail = generation({
      kind,
      operation,
      artifacts: [],
      input: {
        prompt: 'original',
        settings: {},
        reference_assets: [
          {
            key: 'ref',
            role,
            index: 0,
            name: 'reference',
            mime_type: role === 'audio_input' ? 'audio/wav' : 'image/png',
            availability: 'expired',
            content_url: null,
            expires_at: 1,
          },
        ],
      },
    });
    await expect(
      fetchPlaygroundGeneration({ ...scope, kind }, 'request_1', {
        signal: signal(),
        fetcher: vi.fn<typeof fetch>().mockResolvedValue(Response.json(detail)),
      }),
    ).rejects.toMatchObject({ status: 502 });
  },
);

test('a stalled JSON response is bounded by the shared 15 second budget even if fetch ignores cancellation', async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn<typeof fetch>().mockReturnValue(new Promise<Response>(() => {}));
  const checked = expect(
    fetchPlaygroundHistory(scope, { signal: signal(), fetcher }),
  ).rejects.toMatchObject({ status: 504 });
  try {
    await vi.advanceTimersByTimeAsync(15000);
    await checked;
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
