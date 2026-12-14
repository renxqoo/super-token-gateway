import { isRecord } from '../../src/lib/validation';
import { publishedAgreements } from '../../src/modules/agreements/testing';
import { parseRequestExamples } from '../../src/modules/models/integration/integration-contract';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer as createHttpsServer, type ServerOptions } from 'node:https';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import liveSeeds from '../../docs/contracts/ui-message-seeds.json';
import {
  publishedModels,
  publishedModelFacets,
  publishedSite,
  publishedNavigation,
  publishedHome,
  publishedAbout,
  fixtureId,
} from './content-fixtures';
import { listenAuthTestServer } from '../auth-e2e/listen-auth-test-server';
import { readAuthTestJson } from '../auth-e2e/read-auth-test-json';
import { speechModelFixture } from './playground-speech-fixture';
import { referenceModelFixture } from './reference-model-fixture';
import { announcementFixture } from './announcement-fixture';
import {
  BLOG_E2E_PREVIEW_GRANT,
  blogFixtureArticles,
  createPreviewBlogArticle,
  findBlogFixtureDetail,
  queryBlogFixtureCatalog,
} from './blog-fixture';

const heroVideoPath = 'public/assets/model-pages/pottery-camera-study.mp4';

export interface ContentTestState {
  homeReadCount: number;
  interfaceReadCount: number;
  navigationCreationEnabled: boolean;
  creationShortcutEnabled: boolean;
  navigationExpanded: boolean;
  navigationMissing: boolean;
  headerMenuMissing: boolean;
  announcements: boolean;
  announcementsUnavailable: boolean;
  announcementStartsAt: string | null;
  announcementEndsAt: string | null;
  unavailable: boolean;
  publicationUnavailable: boolean;
  localizedInterfaceStalled: boolean;
  homeUnpublished: boolean;
  twoRowStarters: boolean;
  british: boolean;
  chineseAlias: boolean;
  modelsDelayed: boolean;
  heroBackground: boolean;
  directoryUnpublished: boolean;
  agreementsUnpublished: boolean;
  agreementsMalformed: boolean;
  legalLinksMissing: boolean;
  socialLinksEmpty: boolean;
  socialLinksMalformed: boolean;
  socialLinksExpanded: boolean;
  blogUnavailable: boolean;
}
export function createContentTestState(): ContentTestState {
  return {
    homeReadCount: 0,
    interfaceReadCount: 0,
    navigationCreationEnabled: false,
    creationShortcutEnabled: false,
    navigationExpanded: false,
    navigationMissing: false,
    headerMenuMissing: false,
    announcements: false,
    announcementsUnavailable: false,
    announcementStartsAt: null,
    announcementEndsAt: null,
    unavailable: false,
    publicationUnavailable: false,
    localizedInterfaceStalled: false,
    homeUnpublished: false,
    twoRowStarters: false,
    british: false,
    chineseAlias: false,
    modelsDelayed: false,
    heroBackground: false,
    directoryUnpublished: false,
    agreementsUnpublished: false,
    agreementsMalformed: false,
    legalLinksMissing: false,
    socialLinksEmpty: false,
    socialLinksMalformed: false,
    socialLinksExpanded: false,
    blogUnavailable: false,
  };
}
export async function handleContentTestControl(
  request: IncomingMessage,
  response: ServerResponse,
  state: ContentTestState,
) {
  const input = await readAuthTestJson(request);
  if (!input) {
    response.writeHead(400).end();
    return;
  }
  if (input.reset === true) Object.assign(state, createContentTestState());
  for (const key of [
    'navigationCreationEnabled',
    'creationShortcutEnabled',
    'navigationExpanded',
    'navigationMissing',
    'headerMenuMissing',
    'announcements',
    'announcementsUnavailable',
    'unavailable',
    'publicationUnavailable',
    'localizedInterfaceStalled',
    'homeUnpublished',
    'twoRowStarters',
    'british',
    'chineseAlias',
    'modelsDelayed',
    'heroBackground',
    'directoryUnpublished',
    'agreementsUnpublished',
    'agreementsMalformed',
    'legalLinksMissing',
    'socialLinksEmpty',
    'socialLinksMalformed',
    'socialLinksExpanded',
    'blogUnavailable',
  ] as const)
    if (typeof input[key] === 'boolean') state[key] = input[key];
  for (const key of ['announcementStartsAt', 'announcementEndsAt'] as const)
    if (
      input[key] === null ||
      (typeof input[key] === 'string' && Number.isFinite(Date.parse(input[key])))
    )
      state[key] = input[key];
  send(response, state);
}
function send(response: ServerResponse, body: unknown, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}
function envelope(locale: string, state: ContentTestState, data: unknown) {
  return {
    contractVersion: 'oneaster-public.v3',
    locale,
    revision: (state.british ? 'b' : 'a').repeat(64),
    data,
  };
}
export async function startContentTestUpstream(
  state: ContentTestState,
  tls: ServerOptions | undefined,
  port = 0,
) {
  const handler = (request: IncomingMessage, response: ServerResponse) => {
    if (state.publicationUnavailable) return send(response, { error: 'SOURCE_UNAVAILABLE' }, 503);
    const url = new URL(request.url ?? '/', 'https://content.test');
    if (
      state.localizedInterfaceStalled &&
      url.pathname === '/v1/public/interface' &&
      url.searchParams.has('locale')
    )
      return;
    if (
      state.modelsDelayed &&
      new URL(request.url ?? '/', 'https://content.test').pathname === '/v1/public/models'
    ) {
      const timer = setTimeout(() => dispatchContentRequest(request, response, state), 2000);
      response.once('close', () => clearTimeout(timer));
      return;
    }
    dispatchContentRequest(request, response, state);
  };
  const listening = tls
    ? await listenAuthTestServer(createHttpsServer(tls, handler), port)
    : await listenPlainServer(createHttpServer(handler), port);
  return tls ? listening : { ...listening, origin: `http://127.0.0.1:${listening.port}` };
}

async function listenPlainServer(server: HttpServer, port = 0) {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Local content server has no TCP address');
  return { server, port: address.port, origin: `http://127.0.0.1:${address.port}` };
}
function dispatchContentRequest(
  request: IncomingMessage,
  response: ServerResponse,
  state: ContentTestState,
) {
  const url = new URL(request.url ?? '/', 'https://content.test');
  if (handlePreviewRevoke(request, url, response)) return;
  if (request.method !== 'GET') return send(response, { error: 'METHOD_NOT_ALLOWED' }, 405);
  if (sendModelMedia(url.pathname, response)) return;
  if (!validQuery(url.searchParams)) return send(response, { error: 'INVALID_QUERY' }, 400);
  const locale = url.searchParams.get('locale') ?? 'en';
  if (!languagePublication(state).locales.some((entry) => entry.code === locale))
    return send(response, { error: 'INVALID_LOCALE' }, 404);
  if (handleBlogRequest({ request, url, locale }, response, state)) return;
  response.setHeader('ETag', `"${state.british ? 'b' : 'a'}"`);
  if (url.pathname === '/v1/public/interface') {
    state.interfaceReadCount++;
    return sendInterface(url, response, state);
  }
  if (state.unavailable) return send(response, { error: 'SOURCE_UNAVAILABLE' }, 503);
  return dispatchPublicRoute({ url, locale }, response, state);
}

function dispatchPublicRoute(
  context: { url: URL; locale: string },
  response: ServerResponse,
  state: ContentTestState,
) {
  const { url, locale } = context;
  if (url.pathname.startsWith('/v1/public/agreements/')) return sendAgreement(url, response, state);
  if (url.pathname === '/v1/public/announcements')
    return sendAnnouncements(response, state, locale);
  if (url.pathname === '/v1/public/about')
    return send(
      response,
      envelope(locale, state, { about: publishedAbout(locale, state.british) }),
    );
  if (url.pathname === '/v1/public/home') {
    state.homeReadCount++;
    return sendHome(response, state, locale);
  }
  if (url.pathname === '/v1/public/index') return sendIndex(url, response, state);
  if (url.pathname === '/v1/public/sitemap') return sendSitemap(url, response, state);
  return sendModels(url, response, state);
}

function handlePreviewRevoke(request: IncomingMessage, url: URL, response: ServerResponse) {
  if (request.method !== 'POST' || url.pathname !== '/v1/preview/revoke') return false;
  if (request.headers.authorization !== `Bearer ${BLOG_E2E_PREVIEW_GRANT}`) {
    send(response, { error: 'UNAUTHENTICATED' }, 401);
    return true;
  }
  send(response, { success: true, data: { revoked: true } });
  return true;
}

function handleBlogRequest(
  context: { request: IncomingMessage; url: URL; locale: string },
  response: ServerResponse,
  state: ContentTestState,
) {
  const { request, url, locale } = context;
  if (url.pathname.startsWith('/v1/preview/blog/')) {
    sendPreviewBlog({ request, url, locale }, response, state);
    return true;
  }
  if (url.pathname === '/v1/public/blog') {
    if (state.unavailable || state.blogUnavailable)
      send(response, { error: 'SOURCE_UNAVAILABLE' }, 503);
    else send(response, envelope(locale, state, queryBlogFixtureCatalog(locale, url.searchParams)));
    return true;
  }
  if (url.pathname.startsWith('/v1/public/blog/')) {
    if (state.unavailable || state.blogUnavailable) {
      send(response, { error: 'SOURCE_UNAVAILABLE' }, 503);
      return true;
    }
    const detail = findBlogFixtureDetail(
      locale,
      decodeURIComponent(url.pathname.slice('/v1/public/blog/'.length)),
    );
    if (!detail) send(response, { error: 'NOT_FOUND' }, 404);
    else send(response, envelope(locale, state, detail));
    return true;
  }
  return false;
}
function sendAnnouncements(response: ServerResponse, state: ContentTestState, locale: string) {
  return state.announcementsUnavailable
    ? send(response, { error: 'SOURCE_UNAVAILABLE' }, 503)
    : send(response, envelope(locale, state, announcementFixture(state)));
}
function sendInterface(url: URL, response: ServerResponse, state: ContentTestState) {
  if ([...url.searchParams.keys()].some((key) => key !== 'locale'))
    return send(response, { error: 'INVALID_QUERY' }, 400);
  const locale = url.searchParams.get('locale') ?? 'en';
  const messages = selectMessages(locale);
  if (state.headerMenuMissing) Reflect.deleteProperty(messages, 'headerMenu');
  if (state.directoryUnpublished) Reflect.deleteProperty(messages.catalog, 'directory');
  const legalLinks = state.agreementsUnpublished
    ? []
    : publishedAgreements().map((item) => ({
        slug: item.slug,
        title: item.title,
        locale: 'en',
        canonicalPath: item.seo.canonicalPath,
      }));
  return send(
    response,
    envelope(locale, state, {
      languages: languagePublication(state),
      initialized: true,
      navigationMenus: state.navigationMissing
        ? undefined
        : {
            'site-header': publishedNavigation(
              locale,
              state.navigationCreationEnabled,
              state.navigationExpanded,
            ),
          },
      legalLinks: state.legalLinksMissing ? undefined : legalLinks,
      messages:
        locale === 'en-GB'
          ? {
              ...messages,
              site: { ...messages.site, brandLine: 'OneAster British English publication' },
              cmsModel: { ...messages.cmsModel, apiDocumentation: 'CMS API connection URLs' },
              payments: { ...messages.payments, presets: 'CMS published payment amounts' },
              keyCreation: {
                ...messages.keyCreation,
                modelsLabel: 'CMS allowed models',
                search: 'CMS model search',
              },
            }
          : messages,
      site: state.unavailable ? null : publishedSite(locale, state.british, state),
    }),
  );
}

function sendModels(url: URL, response: ServerResponse, state: ContentTestState) {
  const locale = url.searchParams.get('locale') ?? 'en';
  const models = publishedModels(locale, state.british);
  const all = models.filter((model) => matchesModel(model, url.searchParams));
  if (url.searchParams.get('sort') === 'title')
    all.sort((left, right) => left.title.localeCompare(right.title));
  if (url.pathname === '/v1/public/models') {
    const page = Number(url.searchParams.get('page') ?? 1);
    const pageSize = Number(url.searchParams.get('pageSize') ?? 20);
    return send(
      response,
      envelope(locale, state, {
        models: all.slice((page - 1) * pageSize, page * pageSize).map(publicCard),
        pagination: {
          page,
          pageSize,
          total: all.length,
          totalPages: Math.ceil(all.length / pageSize),
        },
        facets: publishedModelFacets(all, all, locale),
      }),
    );
  }
  const modelPath = url.pathname.replace(/\/integrations$/, '');
  const model =
    models.find((entry) => modelPath === `/v1/public/models/${entry.slug}`) ??
    referenceModelFixture(modelPath, locale, state.british) ??
    speechModelFixture(modelPath, locale, state.british);
  if (!model) return send(response, { error: 'MODEL_NOT_FOUND' }, 404);
  if (url.pathname.endsWith('/integrations'))
    return sendIntegrations(url, response, { model, state, locale });
  return send(
    response,
    envelope(locale, state, {
      model,
      variants: [],
      comparisons: [],
      comparisonDimensions: [],
      related: models
        .filter((entry) => entry.id !== model.id && entry.developer.id === model.developer.id)
        .slice(0, 3)
        .map((entry) => ({ ...publicCard(entry), reason: 'From the same developer' })),
    }),
  );
}
function exampleProfile(flow: string) {
  if (flow === 'audio.speech') return 'core.speech';
  if (flow === 'audio.transcribe') return 'core.transcriptions';
  if (flow.startsWith('chat.')) return 'core.chat';
  return `core.${flow.split('.')[0]}-tasks`;
}
function sendIntegrations(
  url: URL,
  response: ServerResponse,
  {
    model,
    state,
    locale,
  }: {
    model: { modelId: string; requestExamples: unknown };
    state: ContentTestState;
    locale: string;
  },
) {
  const rows = parseRequestExamples(model.requestExamples);
  const id = url.searchParams.get('exampleId');
  const scenario = id ? rows.find((row) => row.id === id) : rows[0];
  const recipeKey = url.searchParams.get('recipeKey') ?? 'core.http';
  if (!scenario || !scenario.recipeKeys.includes(recipeKey))
    return send(response, { error: 'INVALID_SELECTION' }, 400);
  let protocol = scenario.flowKey;
  if (recipeKey === 'core.anthropic') protocol = 'messages';
  if (recipeKey === 'core.responses') protocol = 'responses';
  const examples = ['curl', 'python', 'javascript', 'typescript', 'go', 'java', 'php'].map(
    (key) => ({
      key,
      language: key === 'curl' ? 'cURL' : key,
      code: `${key}: ${model.modelId} ${protocol}`,
      requirements: ['Use your own API key and one retained intent identifier.'],
    }),
  );
  return send(
    response,
    envelope(locale, state, {
      modelId: model.modelId,
      exampleId: scenario.id,
      profileKey: exampleProfile(scenario.flowKey),
      recipeKey,
      flowKey: scenario.flowKey,
      examples,
      agentInstructions: `Call ${model.modelId} using ${scenario.flowKey} with a retained intent.`,
      documentationUrl: 'https://docs.oneaster.ai/',
    }),
  );
}
function sendIndex(url: URL, response: ServerResponse, state: ContentTestState) {
  const locale = url.searchParams.get('locale') ?? 'en';
  const kind = url.searchParams.get('kind');
  if (kind !== 'model-guides') return send(response, { error: 'INVALID_KIND' }, 400);
  return exportItems(
    response,
    { kind, locale },
    publishedModels(locale, state.british).map((model) => ({
      id: model.id,
      slug: model.slug,
      title: model.title,
      summary: model.summary,
      modelId: model.modelId,
      category: model.category,
      modelKind: model.modelKind,
    })),
  );
}
function sendSitemap(url: URL, response: ServerResponse, state: ContentTestState) {
  const raw = url.searchParams.get('bucket');
  if (
    [...url.searchParams.keys()].some((key) => key !== 'bucket') ||
    (raw !== null && !/^(?:[0-9]|1[0-5])$/.test(raw))
  )
    return send(response, { error: { code: 'invalid_input' } }, 400);
  const bucket = raw === null ? null : Number(raw);
  const items = languagePublication(state)
    .locales.flatMap(({ code }) => sitemapItems(code, state))
    .filter(
      (item) =>
        bucket === null ||
        (createHash('sha256').update(item.canonicalPath).digest().at(0) ?? 0) % 16 === bucket,
    );
  return exportItems(response, { kind: 'sitemap', locale: 'en' }, items);
}
function contentDate() {
  return '2026-10-23T00:00:00.000Z';
}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .toSorted(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, canonical(child)]),
    );
  return value;
}
function exportItems(
  response: ServerResponse,
  { kind, locale }: { kind: string; locale: string },
  items: unknown[],
) {
  const lines = items.map(
    (data, sequence) => `${JSON.stringify(canonical({ type: 'item', sequence, data }))}\n`,
  );
  const digest = createHash('sha256').update(lines.join('')).digest('hex');
  response.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' });
  response.end(
    `${JSON.stringify({ type: 'start', contractVersion: 'oneaster-public.v3', kind, locale, id: fixtureId(601) })}\n${lines.join('')}${JSON.stringify({ type: 'end', count: items.length, digest })}\n`,
  );
}
function languagePublication(state: ContentTestState) {
  const locales = [
    { code: 'en', label: 'English', shortLabel: 'EN', htmlLang: 'en', direction: 'ltr' },
    { code: 'zh', label: '简体中文', shortLabel: '中', htmlLang: 'zh-CN', direction: 'ltr' },
    { code: 'ar', label: 'العربية', shortLabel: 'ع', htmlLang: 'ar', direction: 'rtl' },
    { code: 'de', label: 'Deutsch', shortLabel: 'DE', htmlLang: 'de', direction: 'ltr' },
    { code: 'fr', label: 'Français', shortLabel: 'FR', htmlLang: 'fr', direction: 'ltr' },
  ];
  if (state.chineseAlias)
    locales.push({
      code: 'cn',
      label: '简体中文 cn',
      shortLabel: '中',
      htmlLang: 'zh-CN',
      direction: 'ltr',
    });
  if (state.british)
    locales.push({
      code: 'en-GB',
      label: 'English (UK)',
      shortLabel: 'UK',
      htmlLang: 'en-GB',
      direction: 'ltr',
    });
  return { defaultLocale: 'en', locales };
}
function selectMessages(locale: string) {
  let language = locale;
  if (locale === 'en-GB') language = 'en';
  if (locale === 'cn') language = 'zh';
  if (
    language !== 'en' &&
    language !== 'zh' &&
    language !== 'ar' &&
    language !== 'de' &&
    language !== 'fr'
  )
    throw new Error('Unpublished test locale');
  return structuredClone(liveSeeds.locales[language]);
}
type ModelFixture = ReturnType<typeof publishedModels>[number];
function matchesModel(model: ModelFixture, query: URLSearchParams) {
  const values: Record<string, string[]> = {
    task: model.technicalCapabilities.tasks,
    input: model.technicalCapabilities.inputs,
    output: model.technicalCapabilities.outputs,
    capability: model.technicalCapabilities.features,
    developer: [model.developer.id],
    category: [model.category.key],
    ids: [model.id],
  };
  if (
    Object.entries(values).some(
      ([key, allowed]) =>
        query.has(key) &&
        !(key === 'ids'
          ? (query.get(key) ?? '').split(',').includes(model.id)
          : allowed.includes(query.get(key) ?? '')),
    )
  )
    return false;
  const search = query.get('q')?.trim().toLocaleLowerCase('en');
  return (
    !search ||
    [model.title, model.modelId, model.developer.title, model.summary].some((text) =>
      text.toLocaleLowerCase('en').includes(search),
    )
  );
}
function sendModelMedia(path: string, response: ServerResponse) {
  if (path === `/v1/public/media/${fixtureId(306)}`) {
    const poster = readFileSync('public/assets/model-pages/product-studio.webp');
    response
      .writeHead(200, {
        'Content-Type': 'image/webp',
        'Content-Length': poster.length,
        'Cache-Control': 'no-store',
      })
      .end(poster);
    return true;
  }
  if (path === `/v1/public/media/${fixtureId(305)}`) {
    const heroVideo = readFileSync(heroVideoPath);
    response.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Content-Length': heroVideo.byteLength,
      'Cache-Control': 'no-store',
    });
    response.end(heroVideo);
    return true;
  }
  const name = mediaName(path);
  if (!name) return false;
  response.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
  response.end(readFileSync(`scripts/content-e2e/fixtures/${name}.png`));
  return true;
}

function validQuery(query: URLSearchParams) {
  return (
    !['snapshot', 'includeHeroSlides', 'categoryFacetScope'].some((key) => query.has(key)) &&
    [...query.keys()].every((key) => query.getAll(key).length === 1)
  );
}

function mediaName(path: string) {
  if ([301, 303].some((id) => path === `/v1/public/media/${fixtureId(id)}`)) return 'developer';
  if ([302, 304].some((id) => path === `/v1/public/media/${fixtureId(id)}`)) return 'model';
  return null;
}

function sitemapItems(locale: string, state: ContentTestState) {
  const home = publishedHome(locale, state.british);
  return [
    {
      kind: 'home',
      locale,
      canonicalPath: `/${locale}`,
      updatedAt: contentDate(),
      translations: home.translations,
    },
    ...['/about', '/models', '/pricing', '/blog'].map((path) => ({
      kind: 'catalog',
      locale,
      canonicalPath: `/${locale}${path}`,
      updatedAt: contentDate(),
      translations: languagePublication(state).locales.map(({ code }) => ({
        locale: code,
        canonicalPath: `/${code}${path}`,
        updatedAt: contentDate(),
        allowIndex: true,
      })),
    })),
    ...blogFixtureArticles(locale)
      .filter((article) => article.seo.allowIndex)
      .map((article) => ({
        locale,
        canonicalPath: article.seo.canonicalPath,
        updatedAt: article.updatedAt,
        translations: article.translations,
      })),
    ...(locale === 'en' && !state.agreementsUnpublished
      ? publishedAgreements().map((agreement) => ({
          locale,
          canonicalPath: agreement.seo.canonicalPath,
          updatedAt: agreement.updatedAt,
          translations: agreement.translations,
        }))
      : []),
    ...publishedModels(locale, state.british)
      .filter((model) => model.seo.allowIndex)
      .map((model) => ({
        kind: 'model',
        locale,
        canonicalPath: model.seo.canonicalPath,
        updatedAt: model.updatedAt,
        translations: model.translations,
      })),
  ];
}

function publishedHeroBackground(index: number, videoPublished: boolean) {
  if (index >= 2) return { kind: 'none' };
  const media = readFileSync(
    `scripts/content-e2e/fixtures/${index === 0 ? 'developer' : 'model'}.png`,
  );
  const image = {
    bindingId: fixtureId(303 + index),
    mediaDocumentId: fixtureId(803 + index),
    url: `/v1/public/media/${fixtureId(303 + index)}`,
    mimeType: 'image/png',
    bytes: media.byteLength,
    digest: createHash('sha256').update(media).digest('hex'),
    alt: `Published hero background ${index + 1}`,
    width: 32,
    height: 32,
  };
  if (videoPublished && index === 1) {
    const heroVideo = readFileSync(heroVideoPath);
    return {
      kind: 'video',
      media: {
        bindingId: fixtureId(305),
        mediaDocumentId: fixtureId(805),
        url: `/v1/public/media/${fixtureId(305)}`,
        mimeType: 'video/mp4',
        bytes: heroVideo.byteLength,
        digest: createHash('sha256').update(heroVideo).digest('hex'),
        alt: 'Published hero video',
        width: null,
        height: null,
      },
      poster: image,
    };
  }
  return { kind: 'image', media: image };
}

function publicCard(model: ReturnType<typeof publishedModels>[number]) {
  const {
    requestExamples: _examples,
    specificationRows: _specs,
    integrationGuide: _guide,
    content: _content,
    showcase: _showcase,
    media: _media,
    relations: _relations,
    seo: _seo,
    translations: _translations,
    presentation: _presentation,
    parameterReference: _reference,
    ...card
  } = model;
  return card;
}
function addSecondStarterRow(
  data: Record<string, unknown>,
  models: ReturnType<typeof publishedModels>,
) {
  if (!isRecord(data.discovery) || !Array.isArray(data.discovery.groups))
    throw new Error('Missing starter groups');
  const groups = structuredClone(data.discovery.groups);
  const group = groups.find((item) => isRecord(item) && item.kind === 'text');
  if (!isRecord(group) || !Array.isArray(group.models)) throw new Error('Missing text starters');
  for (let index = group.models.length; index < 8; index++) {
    const id = fixtureId(900 + index);
    const slug = `starter-text-${index}`;
    models.push({ ...models[0], id, slug, modelId: slug });
    group.models.push(id);
  }
  data.discovery = { ...data.discovery, groups };
}

function addBenefitImages(benefits: unknown, media: Record<string, unknown>) {
  if (!isRecord(benefits) || !Array.isArray(benefits.items)) throw new Error('Missing benefits');
  const image = publishedHeroBackground(1, false).media;
  for (const item of benefits.items) {
    if (!isRecord(item) || typeof item.id !== 'string') throw new Error('Invalid benefit');
    item.illustration = { collection: 'media', id: fixtureId(804) };
    media[`benefits.items.${item.id}.illustration`] = { ...image, alt: item.title };
  }
}

function sendHome(response: ServerResponse, state: ContentTestState, locale: string) {
  const models = publishedModels(locale, state.british);
  const record = publishedHome(locale, state.british);
  const { data } = record;
  if (
    !isRecord(data) ||
    !isRecord(data.walkthrough) ||
    !Array.isArray(data.walkthrough.steps) ||
    !isRecord(data.hero)
  )
    throw new Error('Missing home guide');
  if (state.twoRowStarters) addSecondStarterRow(data, models);
  const media: Record<string, unknown> = {};
  for (const [index, step] of data.walkthrough.steps.entries()) {
    if (!isRecord(step) || typeof step.id !== 'string') throw new Error('Invalid guide step');
    media[`walkthrough.steps.${step.id}.screenshot`] = publishedHeroBackground(
      index % 2,
      false,
    ).media;
  }
  addBenefitImages(data.benefits, media);
  if (state.heroBackground) {
    const video = publishedHeroBackground(1, true);
    media['hero.background'] = video.media;
    media['hero.poster'] = video.poster;
    data.hero.background = { collection: 'media', id: fixtureId(805) };
    data.hero.poster = { collection: 'media', id: fixtureId(804) };
  }
  const cards = state.homeUnpublished ? [] : models.map(publicCard);
  const providers = Array.from(
    new Map(cards.map(({ developer }) => [developer.id, developer])).values(),
  );
  return send(
    response,
    envelope(locale, state, {
      home: state.homeUnpublished ? null : { ...record, media },
      modelTotal: models.length,
      cards,
      providers,
    }),
  );
}

function sendAgreement(url: URL, response: ServerResponse, state: ContentTestState) {
  const locale = url.searchParams.get('locale') ?? 'en';
  const agreement = publishedAgreements().find(
    (item) => item.slug === url.pathname.split('/').at(-1),
  );
  if (!agreement || locale !== 'en' || state.agreementsUnpublished)
    return send(response, { error: 'NOT_FOUND' }, 404);
  return send(
    response,
    envelope(locale, state, {
      agreement: state.agreementsMalformed
        ? { ...agreement, lastUpdated: '2026-02-30' }
        : agreement,
    }),
  );
}

function sendPreviewBlog(
  context: { request: IncomingMessage; url: URL; locale: string },
  response: ServerResponse,
  state: ContentTestState,
) {
  const { request, url, locale } = context;
  if (request.headers.authorization !== `Bearer ${BLOG_E2E_PREVIEW_GRANT}`)
    return send(response, { error: 'UNAUTHENTICATED' }, 401);
  const slug = url.pathname.slice('/v1/preview/blog/'.length);
  const preview = createPreviewBlogArticle();
  if (locale !== 'en' || slug !== preview.slug) return send(response, { error: 'NOT_FOUND' }, 404);
  response.writeHead(200, {
    'Content-Type': 'application/json',
    'Cache-Control': 'private, no-store',
    'X-Robots-Tag': 'noindex, nofollow',
    'Referrer-Policy': 'no-referrer',
    'X-Preview-Expires-At': new Date(Date.now() + 300_000).toISOString(),
  });
  response.end(JSON.stringify(envelope(locale, state, { post: preview, related: [] })));
}
