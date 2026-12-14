import { configureContentTransport } from '../../testing/configure-content-transport';
import { createHash } from 'node:crypto';
import { afterEach, expect, test, vi } from 'vitest';
import { readContentExport } from '../read-content-export.server';

configureContentTransport();

const start = JSON.stringify({
  type: 'start',
  contractVersion: 'oneaster-public.v3',
  kind: 'model-guides',
  locale: 'en',
  id: '00000000-0000-4000-8000-000000000001',
});
const item =
  '{"data":{"id":"00000000-0000-4000-8000-000000000002","title":"A model"},"sequence":0,"type":"item"}';
const digest = createHash('sha256').update(`${item}\n`).digest('hex');
const end = JSON.stringify({ type: 'end', count: 1, digest });
function upstream(lines: string[]) {
  vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'https://content.oneaster.test');
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>().mockResolvedValue(
      new Response(`${lines.join('\n')}\n`, {
        headers: { 'Content-Type': 'application/x-ndjson' },
      }),
    ),
  );
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

test('an index is exposed only after its sequence, complete count and raw item digest are verified', async () => {
  upstream([start, item, end]);
  expect(
    await readContentExport('/v1/public/index', { kind: 'model-guides', locale: 'en' }),
  ).toEqual([{ id: '00000000-0000-4000-8000-000000000002', title: 'A model' }]);
});

test.each(
  [
    [start, item],
    [start, item.replace('"sequence":0', '"sequence":1'), end],
    [start, item, end.replace('"count":1', '"count":2')],
    [start, item, end.replace(digest, 'a'.repeat(64))],
    [start, item, '{"type":"error","code":"UNAVAILABLE"}'],
    [start.replace('"locale":"en"', '"locale":"zh"'), item, end],
    [start, item, end, item],
  ].map((lines) => ({ lines })),
)('a partial or inconsistent export never produces a partial index', async ({ lines }) => {
  upstream(lines);
  await expect(
    readContentExport('/v1/public/index', { kind: 'model-guides', locale: 'en' }),
  ).rejects.toMatchObject({ reason: 'invalid-response' });
});

test('unrecognized or mixed stream versions are rejected', async () => {
  upstream([start.replace('oneaster-public.v3', 'oneaster-public.v85'), item, end]);
  await expect(
    readContentExport('/v1/public/index', { kind: 'model-guides', locale: 'en' }),
  ).rejects.toMatchObject({ reason: 'invalid-response' });
  upstream([
    start,
    item,
    JSON.stringify({ type: 'end', count: 1, digest, contractVersion: 'oneaster-public.v86' }),
  ]);
  await expect(
    readContentExport('/v1/public/index', { kind: 'model-guides', locale: 'en' }),
  ).rejects.toMatchObject({ reason: 'invalid-response' });
});

test.each([0, 1, 3, 7])(
  'no strict prefix of a valid %i-row export can yield a partial index',
  async (count) => {
    const data = Array.from({ length: count }, (_, sequence) => ({ title: `模型 ${sequence} 🧾` }));
    const items = data.map((entry, sequence) =>
      JSON.stringify({ type: 'item', sequence, data: entry }),
    );
    const hash = createHash('sha256');
    for (const line of items) hash.update(`${line}\n`);
    const frame = JSON.stringify({ type: 'end', count, digest: hash.digest('hex') });
    const fullExport = [start, ...items, frame];
    const query = { kind: 'model-guides', locale: 'en' } as const;
    upstream(fullExport);
    await expect(readContentExport('/v1/public/index', query)).resolves.toEqual(data);
    for (let prefix = 1; prefix < fullExport.length; prefix++) {
      upstream(fullExport.slice(0, prefix));
      await expect(readContentExport('/v1/public/index', query)).rejects.toMatchObject({
        reason: 'invalid-response',
      });
    }
  },
);
