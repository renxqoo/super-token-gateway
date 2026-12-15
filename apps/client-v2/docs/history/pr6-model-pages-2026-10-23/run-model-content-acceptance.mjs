import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs, parseEnv } from 'node:util';
import {sourceCompleteness,productionSitemap,accessibilityAcceptance,performanceAcceptance} from './model-content-audit-checks.mjs';

const { values } = parseArgs({ options: {
  'client-root': { type: 'string', default: process.cwd() },
  'cms-root': { type: 'string' },
  output: { type: 'string' },
  'demo-origin': { type: 'string', default: 'http://127.0.0.1:4191' },
  'cms-origin': { type: 'string', default: 'http://127.0.0.1:4192' },
  'production-origin': { type: 'string', default: 'https://oneaster.com' },
  'demo-only': { type: 'boolean', default: false },
  'demo-mode': { type: 'string', default: 'production-demo' },
  'production-only': { type: 'boolean', default: false },
  'axe-module': { type: 'string', default: '@axe-core/playwright' },
  'bun-executable': { type: 'string', default: 'bun' },
} });
const clientRoot = path.resolve(values['client-root']);
const cmsRoot = path.resolve(values['cms-root'] ?? path.join(clientRoot, '../oneaster-cms'));
const output = path.resolve(values.output ?? path.join(clientRoot, 'output/model-content-acceptance'));
const require = createRequire(path.join(clientRoot, 'package.json'));
const { chromium, expect: baseExpect, request } = require('@playwright/test');
const { default: AxeBuilder } = require(values['axe-module']);
const expect = baseExpect.configure({ timeout: 15_000 });
const locales = ['en', 'zh', 'zh-TW', 'ja', 'ko', 'de', 'fr', 'es', 'pt', 'ru', 'ar', 'id', 'it', 'nl', 'pl', 'tr', 'hi', 'vi'];
const screenshotMobileLocales = new Set(['en', 'zh', 'ja', 'ar']);
assert.ok(!(values['demo-only'] && values['production-only']), 'Choose at most one partial mode');
const demoName = values['demo-mode'];
assert.ok(['development-demo', 'production-demo'].includes(demoName));
const publicSlug = 'seedance-2-5';
const draftSlug = 'veo-3-1';
const cookieName = 'oneaster.cms-preview';
const sources = new Map();
const messages = new Map();
const results = [];
const children = [];
const environments = {};
let browser;

function route(slug, locale) {
  return locale === 'en' ? `/${slug}` : `/${locale}/${slug}`;
}

function token(slug, locale, expiresIn = 300) {
  const claims = { v: 1, slug, locale, exp: Math.floor(Date.now() / 1000) + expiresIn };
  const encoded = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${encoded}.${createHmac('sha256', environments.client.CMS_PREVIEW_SECRET).update(encoded).digest('base64url')}`;
}

function cleanError(error) {
  return String(error?.stack ?? error)
    .replaceAll(environments.client?.CMS_PREVIEW_SECRET ?? 'NO_SECRET_DEFINED', '[redacted-secret]')
    .replace(/([?&]token=)[A-Za-z0-9_.%-]+/g, '$1[redacted-token]');
}

async function check(name, action) {
  const started = performance.now();
  try {
    const detail = await action();
    results.push({ name, status: 'passed', durationMs: Math.round(performance.now() - started), detail });
    process.stdout.write(`PASS ${name}\n`);
  } catch (error) {
    results.push({ name, status: 'failed', durationMs: Math.round(performance.now() - started), error: cleanError(error) });
    process.stderr.write(`FAIL ${name}: ${cleanError(error).split('\n')[0]}\n`);
  }
  await writeReport();
}

async function writeReport() {
  await writeFile(path.join(output, 'acceptance-results.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    source: 'Real Next.js client, real Payload CMS, real Docker PostgreSQL; no mocked CMS responses',
    productionRequested: !values['demo-only'],
    demoRequested: !values['production-only'],
    demoMode: demoName,
    passed: results.filter((item) => item.status === 'passed').length,
    failed: results.filter((item) => item.status === 'failed').length,
    results,
  }, null, 2));
}

async function freePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const {port} = server.address();
  await new Promise((resolve, reject) => { server.close((error) => error ? reject(error) : resolve()); });
  return port;
}

async function startProduction(root, extraEnvironment, {readinessPath, name}) {
  await readFile(path.join(root, '.next/BUILD_ID'), 'utf8');
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const runtime = root === clientRoot ? values['bun-executable'] : process.execPath;
  const runtimeArguments = [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', String(port)];
  if (root === clientRoot) runtimeArguments.unshift('--bun');
  const child = spawn(runtime, runtimeArguments, {
    cwd: root,
    env: { ...process.env, ...extraEnvironment, NODE_ENV: 'production' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  let log = '';
  child.stdout.on('data', (data) => { log = (log + data).slice(-50_000); });
  child.stderr.on('data', (data) => { log = (log + data).slice(-50_000); });
  for (let attempt = 0; attempt < 120; attempt++) {
    if (child.exitCode !== null) throw new Error(`${name} exited before readiness: ${cleanError(log)}`);
    try {
      const response = await fetch(`${origin}${readinessPath}`, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return { origin, child, saveLog: () => writeFile(path.join(output, `${name}.log`), cleanError(log)) };
    } catch {}
    await delay(500);
  }
  throw new Error(`${name} did not become ready: ${cleanError(log)}`);
}

async function stopChildren() {
  for (const child of children.toReversed()) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    const timeout = setTimeout(() => child.kill('SIGKILL'), 5000);
    try { await exited; } finally { clearTimeout(timeout); }
  }
}

let interrupted = false;
async function interrupt(signal) {
  if (interrupted) return;
  interrupted = true;
  results.push({ name: 'runner interrupted', status: 'failed', signal });
  await browser?.close();
  await stopChildren();
  await mkdir(output, { recursive: true });
  await writeReport();
  process.exit(130);
}
process.once('SIGINT', () => { void interrupt('SIGINT'); });
process.once('SIGTERM', () => { void interrupt('SIGTERM'); });

async function cmsPage(api, {slug, locale, previewToken}) {
  const endpoint = previewToken ? 'preview' : 'public';
  const response = await api.get(`/api/model-pages/${endpoint}/${slug}?language=${locale}`, {
    headers: previewToken ? { Authorization: `Bearer ${previewToken}` } : {},
  });
  assert.equal(response.status(), 200, `real CMS ${endpoint} ${locale}/${slug}`);
  return (await response.json()).page;
}

async function checkSeo(page, expected, options) {
  const canonical = new URL(route(expected.slug, expected.locale), options.metadataOrigin).href;
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', canonical);
  const alternates = await page.locator('link[rel="alternate"][hreflang]').evaluateAll((links) =>
    links.map((link) => ({ locale: link.getAttribute('hreflang'), href: link.getAttribute('href') })));
  assert.equal(alternates.length, locales.length, 'Each published locale has exactly one hreflang link');
  assert.deepEqual(new Map(alternates.map((item) => [item.locale, item.href])), new Map(locales.map((locale) => [locale, new URL(route(expected.slug, locale), options.metadataOrigin).href])));
  const robots = await page.locator('meta[name="robots"]').getAttribute('content');
  assert.match(robots ?? '', options.live ? /(?:^|,\s*)index(?:,|$)/ : /noindex/);
  const json = await page.locator('script[type="application/ld+json"]').allTextContents();
  assert.equal(json.length, 1);
  const graph = JSON.parse(json[0])['@graph'];
  const webPage = graph.find((item) => item['@type'] === 'WebPage');
  assert.equal(webPage.url, canonical);
  assert.equal(webPage.inLanguage, expected.locale);
  const faq = graph.find((item) => item['@type'] === 'FAQPage');
  assert.deepEqual(faq.mainEntity.map((item) => [item.name, item.acceptedAnswer.text]), expected.faq.map((item) => [item.question, item.answer]));
  const image = await page.locator('meta[property="og:image"]').getAttribute('content');
  assert.ok(image, 'Open Graph image must be present');
  const imageURL = new URL(image, options.metadataOrigin);
  const imageResponse = await page.request.get(`${options.origin}${imageURL.pathname}${imageURL.search}`);
  assert.equal(imageResponse.status(), 200, 'Open Graph image HTTP status');
  assert.match(imageResponse.headers()['content-type'], /^image\//);
  assert.ok((await imageResponse.body()).length > 1000, 'Open Graph image must contain real image data');
  return { canonical, alternates: alternates.length, openGraphImage: imageURL.href };
}

async function localePages(options) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('pageerror', (error) => consoleErrors.push(error.message));
  try {
    for (const locale of locales) {
      await check(`${options.name}: ${locale} HTML, translation, SEO and screenshot`, async () => {
        consoleErrors.length = 0;
        const expected = sources.get(locale).find((item) => item.slug === publicSlug);
        const response = await page.goto(`${options.origin}${route(publicSlug, locale)}`, { waitUntil: 'networkidle' });
        assert.equal(response.status(), 200);
        await expect(page.locator('html')).toHaveAttribute('lang', locale);
        await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
        await expect(page.getByRole('heading', { level: 1 })).toHaveText(expected.hero.title);
        await expect(page.getByText(expected.hero.summary, { exact: true })).toBeVisible();
        await expect(page.locator('#model-playground-title')).toHaveText(messages.get(locale).playground);
        await expect(page.getByText(expected.overview.body, { exact: true })).toBeVisible();
        const bounds = await page.evaluate(() => ({ content: document.documentElement.scrollWidth, viewport: window.innerWidth }));
        assert.ok(bounds.content <= bounds.viewport + 1, `${locale} desktop has horizontal overflow`);
        await page.screenshot({ path: path.join(output, `${options.name}-${locale}-desktop.png`), fullPage: true, animations: 'disabled' });
        if (screenshotMobileLocales.has(locale)) {
          await page.setViewportSize({ width: 390, height: 844 });
          await page.evaluate(() => window.scrollTo(0, 0));
          const mobileBounds = await page.evaluate(() => ({ content: document.documentElement.scrollWidth, viewport: window.innerWidth }));
          assert.ok(mobileBounds.content <= mobileBounds.viewport + 1, `${locale} mobile has horizontal overflow`);
          await page.screenshot({ path: path.join(output, `${options.name}-${locale}-mobile.png`), fullPage: true, animations: 'disabled' });
          await page.setViewportSize({ width: 1440, height: 1000 });
        }
        assert.deepEqual(consoleErrors.splice(0), [], 'Uncaught browser errors');
        return checkSeo(page, expected, options);
      });
      await page.setViewportSize({ width: 1440, height: 1000 });
    }
  } finally { await context.close(); }
}

async function authorizeContentPreview(page,context,{origin,valid}) {
    for (const invalid of ['', token(draftSlug, 'en', -1), `${valid.slice(0, -8)}AAAAAAAA`]) {
      const result = await page.request.get(`${origin}/api/cms-preview?token=${encodeURIComponent(invalid)}`, { maxRedirects: 0 });
      assert.equal(result.status(), 401);
    }
    const duplicated = await page.request.get(`${origin}/api/cms-preview?token=${valid}&token=${valid}`, { maxRedirects: 0 });
    assert.equal(duplicated.status(), 401);
    const authorization = await page.request.get(`${origin}/api/cms-preview?token=${valid}`, { maxRedirects: 0 });
    assert.equal(authorization.status(), 303);
    assert.equal(authorization.headers().location, `${origin}${route(draftSlug, 'en')}`);
    assert.match(authorization.headers()['cache-control'], /private.*no-store/);
    assert.match(authorization.headers()['x-robots-tag'], /noindex/);
    const cookie = (await context.cookies()).find((item) => item.name === cookieName);
    assert.ok(cookie?.httpOnly);
    assert.equal(cookie.sameSite, 'Lax');
}

async function previewAcceptance(origin, cms) {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    const publicDraft = await cms.get(`/api/model-pages/public/${draftSlug}?language=en`);
    assert.equal(publicDraft.status(), 404);
    const anonymousPage = await page.goto(`${origin}${route(draftSlug, 'en')}`);
    assert.equal(anonymousPage.status(), 404);
    const valid = token(draftSlug, 'en');
    const draft = await cmsPage(cms, {slug:draftSlug,locale:'en',previewToken:valid});
    await authorizeContentPreview(page,context,{origin,valid});
    const response = await page.goto(`${origin}${route(draftSlug, 'en')}`, { waitUntil: 'networkidle' });
    assert.equal(response.status(), 200);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(draft.hero.title);
    await expect(page.locator('a[href="/api/cms-preview/exit"]')).toBeVisible();
    assert.match(await page.locator('meta[name="robots"]').getAttribute('content'), /noindex/);
    assert.equal(await page.locator('link[rel="canonical"]').count(), 0);
    assert.equal(await page.locator('script[type="application/ld+json"]').count(), 0);
    await page.screenshot({ path: path.join(output, `${demoName}-draft-preview.png`), fullPage: true, animations: 'disabled' });
    const crossLanguage = await page.goto(`${origin}${route(draftSlug, 'zh')}`);
    assert.equal(crossLanguage.status(), 404);
    const crossCms = await cms.get(`/api/model-pages/preview/${draftSlug}?language=zh`, { headers: { Authorization: `Bearer ${valid}` } });
    assert.equal(crossCms.status(), 401);
    const crossModel = await cms.get(`/api/model-pages/preview/${publicSlug}?language=en`, { headers: { Authorization: `Bearer ${valid}` } });
    assert.equal(crossModel.status(), 401);
    await page.goto(`${origin}${route(publicSlug, 'en')}`, { waitUntil: 'networkidle' });
    assert.equal(await page.locator('a[href="/api/cms-preview/exit"]').count(), 0, 'A draft token cannot make a different public page a preview');
    await page.goto(`${origin}${route(draftSlug, 'en')}`, { waitUntil: 'networkidle' });
    const exit = await page.request.get(`${origin}/api/cms-preview/exit`, { maxRedirects: 0 });
    assert.equal(exit.status(), 303);
    assert.equal((await context.cookies()).some((item) => item.name === cookieName), false);
    const afterExit = await page.goto(`${origin}${route(draftSlug, 'en')}`);
    assert.equal(afterExit.status(), 404);
    return { draftPublicStatus: 404, previewStatus: 200, crossLanguageStatus: 401, exitStatus: 303 };
  } finally { await context.close(); }
}

async function mockAcceptance(origin, cms) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  try {
    const content = await cmsPage(cms, {slug:publicSlug,locale:'en'});
    const base = { slug: publicSlug, locale: 'en', variantKey: content.defaultVariantKey };
    const invalid = await page.request.post(`${origin}/api/model-playground/mock`, { data: { ...base, inputs: { prompt: '', reference_image: 'https://localhost/private', unexpected_field: true } } });
    assert.equal(invalid.status(), 400);
    assert.deepEqual((await invalid.json()).errors, { unexpected_field: 'unknown', prompt: 'required', reference_image: 'url' });
    const success = await page.request.post(`${origin}/api/model-playground/mock`, { data: { ...base, inputs: { prompt: 'A product designer prepares a ceramic studio.' } } });
    assert.equal(success.status(), 200);
    const response = await success.json();
    assert.equal(response.mode, 'mock');
    assert.equal(response.generated, false);
    assert.equal(response.request.inputs.prompt, 'A product designer prepares a ceramic studio.');
    assert.equal(response.example.key, content.playground.defaultExampleKey);
    assert.match(success.headers()['cache-control'], /no-store/);
    await page.goto(`${origin}${route(publicSlug, 'en')}`, { waitUntil: 'networkidle' });
    const prompt = page.locator('#cms-input-prompt');
    await prompt.fill('');
    await page.locator('#model-playground button[type="submit"]').click();
    await expect(page.getByText(messages.get('en').errorRequired, { exact: true })).toBeVisible();
    await prompt.fill('A real browser checks the saved mock example.');
    const responsePromise = page.waitForResponse((item) => item.url().endsWith('/api/model-playground/mock') && item.request().method() === 'POST');
    await page.locator('#model-playground button[type="submit"]').click();
    assert.equal((await responsePromise).status(), 200);
    await expect(page.locator('#model-playground form [role="status"]')).toHaveText(messages.get('en').mockComplete);
    await page.screenshot({ path: path.join(output, `${demoName}-mock-success.png`), fullPage: true, animations: 'disabled' });
    return { invalidStatus: 400, successStatus: 200, mode: response.mode, generated: response.generated, realProviderInvocation: false };
  } finally { await context.close(); }
}

async function missingPages(origin) {
  const api = await request.newContext({ baseURL: origin });
  try {
    const statuses = {};
    for (const location of ['/acceptance-model-does-not-exist', '/zz/seedance-2-5', '/zh-tw/seedance-2-5', '/en/seedance-2-5/extra']) {
      const response = await api.get(location);
      statuses[location] = response.status();
      assert.equal(response.status(), 404, location);
    }
    return statuses;
  } finally { await api.dispose(); }
}

async function runProduction() {
      await check('production: real Next.js CMS and client start with mock disabled', async () => {
        const productionCms = await startProduction(cmsRoot, { ...environments.cms, CMS_CLIENT_URL: values['production-origin'] }, {readinessPath:'/api/media', name:'production-cms'});
        const productionClient = await startProduction(clientRoot, {
          ...environments.client, CMS_URL: productionCms.origin, CMS_DEMO_MODE: 'false', ONEASTER_APP_ORIGIN: values['production-origin'],
        }, {readinessPath:'/robots.txt', name:'production-client'});
        try {
          await localePages({ name: 'production', origin: productionClient.origin, metadataOrigin: values['production-origin'], live: true });
          await check('production: disabled mock endpoint and no run button', async () => {
            const context = await browser.newContext();
            try {
              const response = await context.request.post(`${productionClient.origin}/api/model-playground/mock`, { data: { slug: publicSlug, locale: 'en', variantKey: 'invalid', inputs: {} } });
              assert.equal(response.status(), 404);
              assert.deepEqual(await response.json(), { error: 'mock_disabled', mode: 'mock', generated: false });
              const page = await context.newPage();
              await page.goto(`${productionClient.origin}${route(publicSlug, 'en')}`, { waitUntil: 'networkidle' });
              assert.equal(await page.locator('#model-playground button[type="submit"]').count(), 0);
              await expect(page.getByText(messages.get('en').disabledNotice, { exact: true })).toBeVisible();
            } finally { await context.close(); }
          });
          await check('production: sitemap contains 684 published translations and no drafts', () => productionSitemap(productionClient.origin, values['production-origin'], {request,locales,sources,route,draftSlug,output}));
          await check('production: absent content returns 404', () => missingPages(productionClient.origin));
          await accessibilityAcceptance({ name: 'production', origin: productionClient.origin }, {browser,check,route,publicSlug,output,AxeBuilder});
          await performanceAcceptance(productionClient.origin, {browser,check,route,publicSlug,output});
        } finally {
          await productionCms.saveLog();
          await productionClient.saveLog();
        }
        return { cmsMode: 'production', clientMode: 'production', demo: false };
      });
}

async function run() {
  await mkdir(output, { recursive: true });
  const clientPackage = JSON.parse(await readFile(path.join(clientRoot, 'package.json'), 'utf8'));
  const bunVersion = spawnSync(values['bun-executable'], ['--version'], { encoding: 'utf8' });
  assert.equal(bunVersion.status, 0, 'The pinned Bun executable must be available');
  assert.equal(bunVersion.stdout.trim(), clientPackage.engines.bun, 'Use the repository pinned Bun version');
  environments.client = parseEnv(await readFile(path.join(clientRoot, '.env'), 'utf8'));
  environments.cms = parseEnv(await readFile(path.join(cmsRoot, '.env'), 'utf8'));
  assert.ok(environments.client.CMS_PREVIEW_SECRET?.length >= 32);
  assert.equal(environments.client.CMS_PREVIEW_SECRET, environments.cms.CMS_PREVIEW_SECRET);
  for (const locale of locales) {
    sources.set(locale, JSON.parse(await readFile(path.join(cmsRoot, 'data/model-pages', `${locale}.json`), 'utf8')));
    messages.set(locale, JSON.parse(await readFile(path.join(clientRoot, 'src/modules/cms-model-page/messages', `${locale}.json`), 'utf8')));
  }
  browser = await chromium.launch();
  const cms = await request.newContext({ baseURL: values['cms-origin'] });
  try {
    await check('real CMS: 684 published records across 18 languages match source content', () => sourceCompleteness(cms, {locales,sources}));
    if (!values['production-only']) {
      await localePages({ name: demoName, origin: values['demo-origin'], metadataOrigin: values['demo-origin'], live: false });
      await check(`${demoName}: unpublished draft, signed preview, cross-language isolation, exit`, () => previewAcceptance(values['demo-origin'], cms));
      await check(`${demoName}: invalid input and successful mock through HTTP and browser`, () => mockAcceptance(values['demo-origin'], cms));
      await check(`${demoName}: missing pages and unsupported locales return 404`, () => missingPages(values['demo-origin']));
      await accessibilityAcceptance({ name: demoName, origin: values['demo-origin'] }, {browser,check,route,publicSlug,output,AxeBuilder});
      await check(`${demoName}: noindex robots and empty sitemap`, async () => {
      const api = await request.newContext({ baseURL: values['demo-origin'] });
      try {
        assert.match(await (await api.get('/robots.txt')).text(), /^Disallow: \/$/m);
        assert.equal((await (await api.get('/sitemap.xml')).text()).includes('<loc>'), false);
      } finally { await api.dispose(); }
      });
    }
    if (!values['demo-only']) await runProduction();
  } finally { await cms.dispose(); }
}

try {
  await run();
} catch (error) {
  results.push({ name: 'runner', status: 'failed', error: cleanError(error) });
  process.stderr.write(`${cleanError(error)}\n`);
} finally {
  await browser?.close();
  await stopChildren();
  await mkdir(output, { recursive: true });
  await writeReport();
}
process.exitCode = results.some((item) => item.status === 'failed') ? 1 : 0;
