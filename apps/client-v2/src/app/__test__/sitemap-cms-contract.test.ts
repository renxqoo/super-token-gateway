import { createHash } from 'node:crypto';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { afterEach, expect, test, vi } from 'vitest';
import { configureContentTransport } from '../../lib/testing/configure-content-transport';
import { GET } from '../sitemap/[id]/route';
import { GET as getIndex } from '../sitemap.xml/route';

configureContentTransport();
vi.mock('next/server', () => ({ connection: () => Promise.resolve() }));
vi.mock('../../i18n/server', () => ({
  getLanguagePublication: () => Promise.resolve({ locales: [{ code: 'en', htmlLang: 'en' }] }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function stubSitemapExport(serve: (query: string) => Response | Promise<Response>) {
  vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'https://content.oneaster.test');
  vi.stubEnv('ONEASTER_SITE_ORIGIN', 'https://oneaster.test');
  const queries: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>().mockImplementation((input) => {
      const url = new URL(input instanceof Request ? input.url : input);
      expect(url.pathname).toBe('/v1/public/sitemap');
      queries.push(url.search);
      return Promise.resolve(serve(url.search));
    }),
  );
  return queries;
}

const start = JSON.stringify({
  type: 'start',
  contractVersion: 'oneaster-public.v3',
  kind: 'sitemap',
  locale: 'en',
  id: '00000000-0000-4000-8000-000000000001',
});
function ndjson(body: string) {
  return new Response(body, { headers: { 'Content-Type': 'application/x-ndjson' } });
}
function exportModel(canonicalPath: string) {
  const translation = {
    locale: 'en',
    canonicalPath,
    updatedAt: '2026-10-23T00:00:00.000Z',
    allowIndex: true,
  };
  const item = `${JSON.stringify({
    type: 'item',
    sequence: 0,
    data: { ...translation, translations: [translation] },
  })}\n`;
  const end = JSON.stringify({
    type: 'end',
    count: 1,
    digest: createHash('sha256').update(item).digest('hex'),
  });
  return ndjson(`${start}\n${item}${end}\n`);
}

function readModel() {
  return GET(new Request('https://oneaster.test/sitemap-model.xml'), {
    params: Promise.resolve({ id: 'model.xml' }),
  });
}

test('semantic sitemap works with the CMS unfiltered export contract', async () => {
  const queries = stubSitemapExport(() => exportModel('/en/models/demo'));
  const response = await readModel();
  expect(response.status).toBe(200);
  expect(await response.text()).toContain('<loc>https://oneaster.test/models/demo</loc>');
  expect(queries).toEqual(['']);
});

test('parallel sitemap requests avoid a CMS export conflict and later requests see new releases', async () => {
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let exporting = false;
  let canonicalPath = '/en/models/demo';
  const queries = stubSitemapExport(async () => {
    if (exporting) return new Response(null, { status: 409 });
    exporting = true;
    started.resolve();
    await finish.promise;
    exporting = false;
    return exportModel(canonicalPath);
  });
  const index = getIndex();
  await started.promise;
  const parallel = Promise.all([index, getIndex(), readModel()]);
  await nextTurn();
  finish.resolve();
  const responses = await parallel;
  expect(responses.map((response) => response.status)).toEqual([200, 200, 200]);
  expect(queries).toEqual(['']);

  canonicalPath = '/en/models/fresh';
  const updated = await readModel();
  expect(await updated.text()).toContain('<loc>https://oneaster.test/models/fresh</loc>');
  expect(queries).toEqual(['', '']);
});

test.each(['capacity error frame', 'truncated stream', 'HTTP conflict', 'HTTP timeout error'])(
  'the index advertises readable CMS buckets when the full export returns a %s',
  async (failure) => {
    const queries = stubSitemapExport((query) => {
      if (query === '?bucket=0') return exportModel('/en/models/probe-44');
      if (query === '?bucket=11') return exportModel('/en/models/demo');
      if (failure === 'HTTP conflict')
        return Response.json({ error: { code: 'capacity_exceeded' } }, { status: 409 });
      if (failure === 'HTTP timeout error') return new Response(null, { status: 500 });
      if (failure === 'capacity error frame')
        return ndjson(`${start}\n{"type":"error","code":"capacity_exceeded"}\n`);
      return ndjson(`${start}\n`);
    });
    const index = await getIndex();
    expect(index.status).toBe(200);
    const locations = [...(await index.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map(
      (match) => match[1],
    );
    expect(locations).toEqual(
      Array.from({ length: 16 }, (_, bucket) => `https://oneaster.test/sitemap-${bucket}.xml`),
    );
    const child = await GET(new Request(locations[11]), {
      params: Promise.resolve({ id: '11.xml' }),
    });
    expect(child.status).toBe(200);
    expect(await child.text()).toContain('<loc>https://oneaster.test/models/demo</loc>');
    expect(queries).toEqual(['', '?bucket=0', '?bucket=11']);
  },
);

test('an unreadable full export and invalid probe return 503 without advertising buckets', async () => {
  const queries = stubSitemapExport((query) =>
    query === '' ? ndjson(`${start}\n`) : exportModel('/en/models/demo'),
  );
  const index = await getIndex();
  expect(index.status).toBe(503);
  expect(index.headers.get('cache-control')).toBe('no-store');
  expect(queries).toEqual(['', '?bucket=0']);
});

test.each([true, false])(
  'a bucket probe retries one CMS cleanup conflict and ends with a 200 only if it recovers (%s)',
  async (recovers) => {
    let attempts = 0;
    const queries = stubSitemapExport((query) => {
      if (!query) return ndjson(`${start}\n{"type":"error","code":"capacity_exceeded"}\n`);
      attempts += 1;
      if (attempts > 1 && recovers) return exportModel('/en/models/probe-44');
      return Response.json({ error: { code: 'capacity_exceeded' } }, { status: 409 });
    });
    const index = await getIndex();
    expect(index.status).toBe(recovers ? 200 : 503);
    expect(queries).toEqual(['', '?bucket=0', '?bucket=0']);
  },
);

test('CMS access rejection fails without probing buckets', async () => {
  const queries = stubSitemapExport(() => new Response(null, { status: 403 }));
  expect((await getIndex()).status).toBe(503);
  expect(queries).toEqual(['']);
});

test('CMS outage for both the full export and probe returns 503', async () => {
  const queries = stubSitemapExport(() => new Response(null, { status: 503 }));
  const index = await getIndex();
  expect(index.status).toBe(503);
  expect(await index.text()).not.toContain('<sitemapindex');
  expect(queries).toEqual(['', '?bucket=0']);
});
