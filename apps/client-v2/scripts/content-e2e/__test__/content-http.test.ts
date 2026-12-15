import { request as httpsRequest } from 'node:https';
import type { IncomingMessage } from 'node:http';
import { afterEach, expect, test, vi } from 'vitest';
import { isRecord } from '../../../src/lib/validation';
import { readAuthTestTls } from '../../auth-e2e/read-auth-test-tls';
import { closeAuthTestServer } from '../../auth-e2e/listen-auth-test-server';
import { createContentTestState, startContentTestUpstream } from '../start-content-test-upstream';
import { assertLocaleMessages } from '../../../src/i18n/message-contract';
import { parsePublishedSite } from '../../../src/modules/site/service/read-published-site.server';
import { parsePublishedHome } from '../../../src/modules/home/service/read-published-home.server';
import { parsePublishedModelCard } from '../../../src/modules/models/server';
import { parsePublishedModel } from '../../../src/modules/models/service/cms/parse-published-model.server';
import { parseContentRecord, materializeContentMedia } from '../../../src/lib/content/server';
import { parseContentExport } from '../../../src/lib/content/parse-content-export.server';
import { fixtureId } from '../content-fixtures';

const servers: Awaited<ReturnType<typeof startContentTestUpstream>>[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(servers.splice(0).map((entry) => closeAuthTestServer(entry.server)));
});
async function source() {
  const state = createContentTestState();
  const server = await startContentTestUpstream(state, readAuthTestTls().options);
  servers.push(server);
  vi.stubEnv('ONEASTER_CONTENT_ORIGIN', server.origin);
  return {
    state,
    origin: server.origin,
    read(path: string) {
      return new Promise<{
        status: number;
        etag: string | string[] | undefined;
        contentType: string | undefined;
        body: unknown;
      }>((resolve, reject) => {
        const request = httpsRequest(
          `${server.origin}${path}`,
          { rejectUnauthorized: false },
          (response: IncomingMessage) => {
            const chunks: Buffer[] = [];
            response.on('data', (chunk: Buffer) => chunks.push(chunk));
            response.on('end', () =>
              resolve({
                status: response.statusCode ?? 0,
                etag: response.headers.etag,
                contentType: response.headers['content-type'],
                body: response.headers['content-type']?.includes('application/json')
                  ? JSON.parse(Buffer.concat(chunks).toString())
                  : Buffer.concat(chunks).toString(),
              }),
            );
            response.on('error', reject);
          },
        );
        request.on('error', reject);
        request.end();
      });
    },
  };
}

function data(value: unknown) {
  if (!isRecord(value) || value.contractVersion !== 'oneaster-public.v3' || !isRecord(value.data))
    throw new Error('Invalid envelope');
  return value.data;
}
function models(value: unknown) {
  const catalog = data(value);
  if (!Array.isArray(catalog.models)) throw new Error('Missing models');
  return catalog.models;
}
function home(value: unknown, locale: string) {
  const aggregate = data(value);
  const record = parseContentRecord(aggregate.home);
  if (!isRecord(record.data) || !isRecord(record.data.discovery)) throw new Error('Missing home');
  const body = materializeContentMedia(record.data, record.media);
  if (!isRecord(body)) throw new Error('Invalid home media');
  return parsePublishedHome(
    {
      ...body,
      seo: record.seo,
      translations: record.translations,
      locale,

      revision: record.versionId,
      contentUpdatedAt: record.updatedAt,
    },
    { locale },
  );
}
test('HTTP fixture serves valid interface, homepage and catalog publications', async () => {
  const locale = 'en';
  const upstream = await source();
  const [ui, homepage, catalog] = await Promise.all([
    upstream.read(`/v1/public/interface?locale=${locale}`),
    upstream.read(`/v1/public/home?locale=${locale}`),
    upstream.read(`/v1/public/models?locale=${locale}`),
  ]);
  for (const result of [ui, homepage, catalog]) {
    expect(result.status).toBe(200);
    expect(result.etag).toBeDefined();
  }
  const interfaceData = data(ui.body);
  expect(() => assertLocaleMessages(interfaceData.messages)).not.toThrow();
  const site = parseContentRecord(interfaceData.site);
  const siteData = materializeContentMedia(site.data, site.media);
  if (!isRecord(siteData)) throw new Error('Invalid site media');
  expect(
    parsePublishedSite(
      {
        ...siteData,
        seo: site.seo,
        translations: site.translations,
        locale,
        version: 'site-content.v1',
        revision: site.versionId,
        contentUpdatedAt: site.updatedAt,
      },
      locale,
    ).locale,
  ).toBe(locale);
  expect(home(homepage.body, locale).locale).toBe(locale);
  for (const entry of models(catalog.body)) {
    if (!isRecord(entry) || typeof entry.slug !== 'string') throw new Error('Missing slug');
    const { slug } = entry;
    expect(parsePublishedModelCard(entry).slug).toBe(slug);
    expect(entry).not.toHaveProperty('requestExamples');
    const detail = data((await upstream.read(`/v1/public/models/${slug}?locale=en`)).body);
    expect(parsePublishedModel(detail.model, { locale, slug }).slug).toBe(slug);
  }
});
test('the interface fixture refuses unsupported query fields', async () => {
  const upstream = await source();
  expect(await upstream.read('/v1/public/interface?locale=en&draft=true')).toMatchObject({
    status: 400,
    body: { error: 'INVALID_QUERY' },
  });
});
test('independent HTTP aggregates can observe a new publication without a global frozen lease', async () => {
  const upstream = await source();
  expect(data((await upstream.read('/v1/public/interface')).body).languages).not.toMatchObject({
    locales: expect.arrayContaining([expect.objectContaining({ code: 'en-GB' })]),
  });
  upstream.state.british = true;
  const result = await upstream.read('/v1/public/interface');
  expect(result.body).toMatchObject({ revision: 'b'.repeat(64) });
  expect(data(result.body).languages).toMatchObject({
    locales: expect.arrayContaining([expect.objectContaining({ code: 'en-GB' })]),
  });
  expect(
    (await upstream.read(`/v1/public/models?locale=en&snapshot=${'a'.repeat(64)}`)).status,
  ).toBe(400);
});
test('unknown public resources stay missing and unavailable content retains usable software messages', async () => {
  const upstream = await source();
  expect((await upstream.read('/v1/public/docs/absent?locale=en')).status).toBe(404);
  upstream.state.unavailable = true;
  for (const path of [
    '/v1/public/home?locale=en',
    '/v1/public/models?locale=en',
    '/v1/public/index?kind=model-guides&locale=en',
    '/v1/public/sitemap?bucket=0',
  ])
    expect((await upstream.read(path)).status).toBe(503);
  const result = await upstream.read('/v1/public/interface');
  expect(data(result.body).site).toBeNull();
  expect(() => assertLocaleMessages(data(result.body).messages)).not.toThrow();
});
test('sitemap exports accept only the CMS bucket selector instead of the client shard name', async () => {
  const upstream = await source();
  for (const query of ['shard=0', 'bucket=16', 'bucket=-1', 'bucket=0&unknown=1'])
    expect((await upstream.read(`/v1/public/sitemap?${query}`)).status).toBe(400);
  const result = await upstream.read('/v1/public/sitemap?bucket=0');
  expect(result.status).toBe(200);
  expect(result.contentType).toBe('application/x-ndjson');
});
test('fixture homepage recommendations come from its catalog and filters return matching media', async () => {
  const upstream = await source();
  const [catalog, homepage, filtered] = await Promise.all([
    upstream.read('/v1/public/models?locale=en'),
    upstream.read('/v1/public/home?locale=en'),
    upstream.read('/v1/public/models?locale=en&task=image-generation&input=text&output=image'),
  ]);
  const cards = models(catalog.body).map((value: unknown) => parsePublishedModelCard(value));
  const featured = data(homepage.body).cards;
  if (!Array.isArray(featured)) throw new Error('Missing featured models');
  expect(featured.length).toBeGreaterThan(0);
  const featuredIds = cards.map((model) => model.modelId);
  for (const card of featured.map((value: unknown) => parsePublishedModelCard(value)))
    expect(featuredIds).toContain(card.modelId);
  const matching = cards.filter(
    (model) =>
      model.tasks.includes('image-generation') &&
      model.inputModalities.includes('text') &&
      model.outputModalities.includes('image'),
  );
  expect(matching.length).toBeGreaterThan(0);
  expect(
    models(filtered.body)
      .map((value: unknown) => parsePublishedModelCard(value))
      .map((model) => model.modelId),
  ).toEqual(matching.map((model) => model.modelId));
});

test('developer and model bindings serve independent real PNG resources', async () => {
  const upstream = await source();
  const detail = data((await upstream.read('/v1/public/models/minimax-m3-1-flash?locale=en')).body);
  const model = parsePublishedModel(detail.model, { locale: 'en', slug: 'minimax-m3-1-flash' });
  expect(model.logo?.url).toBe(`${upstream.origin}/v1/public/media/${fixtureId(302)}`);
  expect(model.developerLogo?.url).toBe(`${upstream.origin}/v1/public/media/${fixtureId(301)}`);
  const developer = await upstream.read(`/v1/public/media/${fixtureId(301)}`);
  const artwork = await upstream.read(`/v1/public/media/${fixtureId(302)}`);
  expect(developer.contentType).toBe('image/png');
  expect(artwork.contentType).toBe('image/png');
  expect(developer.body).not.toBe(artwork.body);
});
test('NDJSON model index exports pass full sequence, count and digest verification', async () => {
  const upstream = await source();
  for (const kind of ['model-guides']) {
    const result = await upstream.read(`/v1/public/index?kind=${kind}&locale=en`);
    expect(result.contentType).toBe('application/x-ndjson');
    expect(typeof result.body).toBe('string');
    const items = await parseContentExport(new Response(String(result.body)), {
      kind,
      locale: 'en',
    });
    expect(items.length).toBe(kind === 'documents' ? 1 : 10);
  }
});
test('generated integration selections are independent responses and reject unknown scenarios', async () => {
  const upstream = await source();
  const result = data(
    (await upstream.read('/v1/public/models/minimax-m3-1-flash/integrations?locale=en')).body,
  );
  expect(result).toMatchObject({
    modelId: 'MiniMax-M3.1-Flash',
    flowKey: 'chat.json',
    recipeKey: 'core.http',
  });
  expect(result.examples).toHaveLength(7);
  expect(
    (
      await upstream.read(
        '/v1/public/models/minimax-m3-1-flash/integrations?locale=en&exampleId=absent',
      )
    ).status,
  ).toBe(400);
});
