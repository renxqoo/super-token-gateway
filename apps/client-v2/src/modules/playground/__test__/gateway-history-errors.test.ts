import { expect, test, vi } from 'vitest';
import { readPlaygroundHistory } from '../service/history.server';
import { access, generation, runHistory, serviceRequest } from './history-fixture';

const unavailable = { status: 503, code: 'playground_history_unavailable' };
const detailRoute = { generationId: 'request_1' };
const assetRoute = { ...detailRoute, assetKey: 'image-0' };
const errorEnvelope = (code: string) => ({ error: { code, message: 'private upstream secret' } });

test.each([404, 405, 500, 501, 502, 503, 504])(
  'an undeployed history list HTTP %s is unavailable rather than an empty or missing resource',
  async (status) => {
    await expect(
      runHistory(
        vi
          .fn<typeof fetch>()
          .mockResolvedValue(Response.json(errorEnvelope('unknown'), { status })),
      ),
    ).rejects.toMatchObject(unavailable);
  },
);

test.each([
  new Response('<html>route missing</html>', { status: 404 }),
  Response.json(errorEnvelope('unknown'), { status: 404 }),
  Response.json({ error: { code: 'generation_not_found' } }, { status: 404 }),
  Response.json({ ...errorEnvelope('generation_not_found'), token: 'secret' }, { status: 404 }),
  Response.json({ error: { code: 'generation_not_found', message: 1 } }, { status: 404 }),
])(
  'a route or malformed detail 404 is never misreported as a missing generation',
  async (response) => {
    await expect(
      runHistory(vi.fn<typeof fetch>().mockResolvedValue(response), detailRoute),
    ).rejects.toMatchObject(unavailable);
  },
);

test('a valid detail not-found envelope preserves privacy without exposing upstream text', async () => {
  await expect(
    runHistory(
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(Response.json(errorEnvelope('generation_not_found'), { status: 404 })),
      detailRoute,
    ),
  ).rejects.toMatchObject({
    status: 404,
    code: 'generation_not_found',
    message: 'Playground request failed',
  });
});

test.each([401, 403])(
  'HTTP %s keeps authentication semantics without reading private errors',
  async (status) => {
    const cancel = vi.fn();
    const response = new Response(new ReadableStream({ cancel }), { status });
    await expect(
      runHistory(vi.fn<typeof fetch>().mockResolvedValue(response)),
    ).rejects.toMatchObject({ status });
    expect(cancel).toHaveBeenCalledTimes(1);
  },
);

test('an undeployed response body is canceled after safe error validation', async () => {
  const cancel = vi.fn();
  const response = new Response(new ReadableStream({ cancel }), {
    status: 404,
    headers: { 'Content-Type': 'text/html' },
  });
  await expect(
    runHistory(vi.fn<typeof fetch>().mockResolvedValue(response), detailRoute),
  ).rejects.toMatchObject(unavailable);
  expect(cancel).toHaveBeenCalledTimes(1);
});

test.each(['GET', 'HEAD'])(
  'an asset content route 404 on %s remains endpoint unavailable',
  async (method) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(generation()))
      .mockResolvedValueOnce(new Response('<html>undeployed</html>', { status: 404 }));
    await expect(
      runHistory(fetcher, assetRoute, serviceRequest('', { method })),
    ).rejects.toMatchObject(unavailable);
  },
);

test.each([
  [404, 'generation_asset_not_found', 'generation_asset_not_found'],
  [409, 'generation_not_ready', 'generation_not_ready'],
  [410, 'generation_asset_expired', 'generation_asset_expired'],
  [503, 'generation_storage_unavailable', 'generation_storage_unavailable'],
  [503, 'generation_artifacts_unavailable', 'generation_artifacts_unavailable'],
] as const)(
  'a defined asset HTTP %s envelope %s preserves its read semantics',
  async (status, sourceCode, code) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(generation()))
      .mockResolvedValueOnce(Response.json(errorEnvelope(sourceCode), { status }));
    await expect(runHistory(fetcher, assetRoute)).rejects.toMatchObject({ status, code });
  },
);

test.each([
  [404, 'artifact_not_found', 'generation_asset_not_found'],
  [409, 'artifact_not_ready', 'generation_not_ready'],
  [410, 'artifact_gone', 'generation_asset_expired'],
  [503, 'artifact_plugin_unavailable', 'generation_artifacts_unavailable'],
] as const)(
  'validated native artifact HTTP %s code %s maps to safe history semantics',
  async (status, sourceCode, code) => {
    const detail = generation({ task_id: 'task_1' });
    detail.artifacts[0].content_url = '/pg/tasks/task_1/artifacts/image-0/content';
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(detail))
      .mockResolvedValueOnce(
        Response.json(
          { error: { code: sourceCode, type: sourceCode, message: 'secret' } },
          { status },
        ),
      );
    await expect(runHistory(fetcher, assetRoute)).rejects.toMatchObject({ status, code });
  },
);

test.each(['12', 'Tue, 10 Nov 2026 00:00:20 GMT', 'invalid', '-5', '1.5', 'Infinity'])(
  'rate limiting uses only a valid Retry-After value: %s',
  async (retryAfter) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-10T00:00:00Z'));
    try {
      const error = await runHistory(
        vi
          .fn<typeof fetch>()
          .mockResolvedValue(
            new Response('secret', { status: 429, headers: { 'Retry-After': retryAfter } }),
          ),
      ).catch((error_: unknown) => error_);
      expect(error).toMatchObject({ status: 429 });
      expect(error).toHaveProperty(
        'retryAfterSeconds',
        { '12': 12, 'Tue, 10 Nov 2026 00:00:20 GMT': 20 }[retryAfter],
      );
    } finally {
      vi.useRealTimers();
    }
  },
);

function runKind(detail: ReturnType<typeof generation>) {
  return readPlaygroundHistory(
    new Request(serviceRequest().url.replace('kind=image', `kind=${detail.kind}`)),
    access,
    {
      headers: new Headers(),
      route: detailRoute,
      fetcher: vi.fn<typeof fetch>().mockResolvedValue(Response.json(detail)),
      readModel: vi.fn().mockResolvedValue({
        modelId: 'vendor/model',
        modelKind: detail.kind,
        primaryCategory: detail.kind,
      }),
    },
  );
}

test.each([
  ['video', 'video.image-to-video', 'reference'],
  ['video', 'video.text-to-video', 'first_frame'],
  ['audio', 'audio.speech', 'audio_input'],
  ['audio', 'audio.music', 'audio_input'],
  ['image', 'image.generate', 'reference'],
] as const)('a %s %s snapshot cannot falsely reuse the role %s', async (kind, operation, role) => {
  const detail = generation({
    kind,
    operation,
    artifacts: [],
    input: {
      prompt: 'Original',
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
  await expect(runKind(detail)).rejects.toMatchObject(unavailable);
});

test.each([
  ['video', 'video.image-to-video', 'first_frame'],
  ['video', 'video.image-to-video', 'last_frame'],
  ['audio', 'audio.transcribe', 'audio_input'],
  ['audio', 'audio.translate', 'audio_input'],
  ['image', 'image.edit', 'reference'],
] as const)('a legitimate %s %s snapshot preserves its %s role', async (kind, operation, role) => {
  const detail = generation({
    kind,
    operation,
    artifacts: [],
    input: {
      prompt: 'Original',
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
  expect((await (await runKind(detail)).json()).input.reference_assets[0].role).toBe(role);
});

test('a valid unsatisfied asset range remains a 416 with bounded content metadata', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(generation()))
    .mockResolvedValueOnce(
      new Response('private upstream body', {
        status: 416,
        headers: { 'Content-Range': 'bytes */4' },
      }),
    );
  await expect(
    runHistory(fetcher, assetRoute, serviceRequest('', { headers: { Range: 'bytes=10-20' } })),
  ).rejects.toMatchObject({ status: 416, contentRange: 'bytes */4' });
});

test.each(['bytes */*', 'bytes */9007199254740992', 'private upstream value'])(
  'invalid unsatisfied range %s never becomes trusted metadata',
  async (contentRange) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(generation()))
      .mockResolvedValueOnce(
        new Response('private upstream body', {
          status: 416,
          headers: { 'Content-Range': contentRange },
        }),
      );
    await expect(
      runHistory(fetcher, assetRoute, serviceRequest('', { headers: { Range: 'bytes=10-20' } })),
    ).rejects.toMatchObject(unavailable);
  },
);

test('rate limiting cancels the unread private upstream error body', async () => {
  const cancel = vi.fn();
  const upstream = new Response(new ReadableStream({ cancel }), {
    status: 429,
    headers: { 'Retry-After': '7' },
  });
  await expect(runHistory(vi.fn<typeof fetch>().mockResolvedValue(upstream))).rejects.toMatchObject(
    { status: 429, retryAfterSeconds: 7 },
  );
  expect(cancel).toHaveBeenCalledTimes(1);
});
