import assert from 'node:assert/strict';
import { reviewScrollableContrast } from './review-scrollable-contrast.mjs';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseArgs } from 'node:util';
const { values } = parseArgs({ options: {
  'client-root': { type: 'string', default: process.cwd() },
  'cms-root': { type: 'string' },
  origin: { type: 'string', default: 'http://127.0.0.1:4191' },
  'cms-origin': { type: 'string', default: 'http://127.0.0.1:4192' },
  'axe-module': { type: 'string', default: '@axe-core/playwright' },
  output: { type: 'string' },
} });
const root = path.resolve(values['client-root']);
const cmsRoot = path.resolve(values['cms-root'] ?? path.join(root, '../oneaster-cms'));
const output = path.resolve(values.output ?? path.join(root, 'output/model-structure-acceptance'));
for (const origin of [values.origin, values['cms-origin']]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(origin).hostname), 'This runner submits mock forms only to local servers.');
const require = createRequire(path.join(root, 'package.json'));
const { chromium, expect } = require('@playwright/test');
const { default: AxeBuilder } = require(values['axe-module']);
const locales = ['en', 'zh', 'zh-TW', 'ja', 'ko', 'de', 'fr', 'es', 'pt', 'ru', 'ar', 'id', 'it', 'nl', 'pl', 'tr', 'hi', 'vi'];
const reports = [];
const sources = new Map();
const messages = new Map();
await mkdir(output, { recursive: true });
for (const locale of locales) {
  sources.set(locale, JSON.parse(await readFile(path.join(cmsRoot, 'data/model-pages', `${locale}.json`), 'utf8')));
  messages.set(locale, JSON.parse(await readFile(path.join(root, 'src/modules/cms-model-page/messages', `${locale}.json`), 'utf8')));
}
const buildId = (await readFile(path.join(root, '.next/BUILD_ID'), 'utf8')).trim();
const browser = await chromium.launch({ headless: true });
function route(slug, locale) { return `${locale === 'en' ? '' : `/${locale}`}/${slug}`; }
async function check(name, action) {
  try { reports.push({ name, status: 'passed', detail: await action() }); process.stdout.write(`PASS ${name}\n`); }
  catch (error) { reports.push({ name, status: 'failed', error: String(error.stack ?? error) }); process.stderr.write(`FAIL ${name}: ${error.message.split("\n")[0]}\n`); }
  await writeFile(path.join(output, 'structure-acceptance.json'), JSON.stringify({ generatedAt: new Date().toISOString(), buildId, origin: values.origin, cmsOrigin: values['cms-origin'], source: 'Real production client, production Payload CMS and Docker PostgreSQL; CMS responses are not mocked', passed: reports.filter(r => r.status === 'passed').length, failed: reports.filter(r => r.status === 'failed').length, reports }, null, 2));
}
async function visit({slug,locale,viewport}, action) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  try {
    const response = await page.goto(`${values.origin}${route(slug, locale)}`, { waitUntil: 'networkidle' });
    assert.equal(response.status(), 200);
    const expected = sources.get(locale).find(p => p.slug === slug);
    const cms = await page.request.get(`${values['cms-origin']}/api/model-pages/public/${slug}?language=${locale}`);
    assert.equal(cms.status(), 200);
    const cmsPage = (await cms.json()).page;
    assert.deepEqual(cmsPage.playground.fields, expected.playground.fields.map(field => ({ ...field, options: field.options ?? [] })));
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(expected.hero.title);
    const detail = await action(page, expected, messages.get(locale));
    assert.deepEqual(errors, []);
    return detail;
  } finally { await context.close(); }
}
async function assertNoOverflow(page) {
  const result = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth }));
  assert.ok(result.scrollWidth <= result.width + 1, `Horizontal body overflow: ${JSON.stringify(result)}`);
  return result;
}
async function navigation(page, t, clickAnchors) {
  const nav = page.getByRole('navigation', { name: t.pageContents, exact: true });
  const links = await nav.getByRole('link').evaluateAll(elements => elements.map(link => ({ href: link.getAttribute('href'), label: link.textContent })));
  assert.ok(links.length >= 7);
  const targetIds = links.map(link => link.href.slice(1));
  assert.equal(new Set(targetIds).size, targetIds.length);
  for (const link of links) {
    const target = page.locator(link.href);
    await expect(target).toHaveCount(1);
    if (clickAnchors) {
      await nav.locator(`a[href="${link.href}"]`).click();
      await expect(page).toHaveURL(new RegExp(`${link.href}$`));
      await expect.poll(async () => {
        const navBounds = await nav.boundingBox();
        const targetBounds = await target.boundingBox();
        return targetBounds.y >= navBounds.y + navBounds.height - 2 && targetBounds.y < page.viewportSize().height - 40;
      }, { timeout: 5000, message: `${link.href} must become visible below sticky navigation after smooth scrolling` }).toBe(true);
    }
  }
  if (clickAnchors) {
    const secondLast = links.at(-2).href;
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${secondLast}$`));
    await page.goForward();
    await expect(page).toHaveURL(new RegExp(`${links.at(-1).href}$`));
  }
  return links;
}
async function parameterTable(page, expected, t) {
  const section = page.locator('#model-parameters');
  await expect(section.getByRole('heading', { level: 2 })).toHaveText(t.parameters);
  await expect(section.getByText(t.parameterNotice, { exact: true })).toBeVisible();
  const table = section.getByRole('table', { name: t.parameters });
  await expect(table.getByRole('row')).toHaveCount(expected.playground.fields.length + 1);
  for (const field of expected.playground.fields) {
    const row = table.getByRole('rowheader').filter({ hasText: field.name });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(field.label);
  }
  const region = section.getByRole('region', { name: t.parameterTable });
  await expect(region).toHaveAttribute('tabindex', '0');
  await region.focus();
  await expect(region).toBeFocused();
  const bounds = await region.evaluate(element => {
    element.scrollLeft = getComputedStyle(element).direction === 'rtl' ? -99999 : 99999;
    const innerTable = element.querySelector('table');
    return { width: element.clientWidth, scrollWidth: element.scrollWidth, tableWidth: innerTable.getBoundingClientRect().width, scrollLeft: element.scrollLeft };
  });
  if (bounds.scrollWidth > bounds.width + 1) assert.ok(Math.abs(bounds.scrollLeft) > 0, 'Parameter table must scroll horizontally in LTR and RTL');
  await region.evaluate(element => { element.scrollLeft = 0; });
  await assertNoOverflow(page);
  return bounds;
}
async function exampleSettings(examples,expected,t) {
  const [example] = expected.examples;
  await expect(examples.getByText(example.prompt, { exact: true })).toBeVisible();
  for (const [name, value] of Object.entries(example.settings)) {
    const field = expected.playground.fields.find(f => f.name === name);
    await expect(examples.getByText(field?.label ?? name, { exact: true })).toBeVisible();
    const label = field?.options?.find(o => o.value === value)?.label;
    const display = typeof value === 'boolean' ? t[value ? 'booleanTrue' : 'booleanFalse'] : label ?? (value === '' ? t.emptyValue : String(value));
    await expect(examples.getByText(display, { exact: true })).toBeVisible();
  }
  return example;
}

async function pageContent(page, expected, t) {
  const variants = page.locator('#model-variants');
  for (const variant of expected.variants) await expect(variants.getByText(variant.description, { exact: true })).toBeVisible();
  if (expected.variants.length === 1) await expect(variants.getByRole('button')).toHaveCount(0);
  for (const highlight of expected.highlights) {
    if (expected.specifications.some(spec => spec.label.trim() === highlight.title.trim() && spec.value.trim() === highlight.body.trim())) {
      await expect(page.getByText(highlight.body, { exact: true })).toHaveCount(1);
    }
  }
  const integration = page.locator('#model-integration');
  await expect(integration.getByText(t.comingSoon, { exact: true })).toBeVisible();
  if (!expected.integration.docsUrl) {
    await expect(integration.getByText(t.apiNotPublished, { exact: true })).toBeVisible();
    await expect(integration.getByText(t.mappingOnly, { exact: true })).toBeVisible();
    await expect(integration.getByRole('link', { name: t.readDocs })).toHaveCount(0);
    await expect(integration.locator('pre')).toHaveCount(0);
    assert.doesNotMatch(await integration.innerText(), /curl\s|Authorization:|Bearer\s|\/v1\/|https?:\/\/api\./i);
  }
  await expect(integration.getByRole('link', { name: t.viewParameters })).toHaveAttribute('href', '#model-parameters');
  const examples = page.locator('#model-examples');
  const example = await exampleSettings(examples,expected,t);
  await examples.getByRole('button', { name: t.loadExample }).first().click();
  await expect(page).toHaveURL(/#model-playground$/);
  await expect(page.locator('#cms-input-prompt')).toBeFocused();
  await expect(page.locator('#cms-input-prompt')).toHaveValue(example.prompt);
  const request = JSON.parse(await page.locator('#model-playground pre').first().innerText());
  for (const [key, value] of Object.entries(example.settings)) assert.deepEqual(request.inputs[key], value);
  return { singleVariant: expected.variants.length === 1, exampleSettings: example.settings, request };
}
function exportedField(field,allowed) {
  return Object.fromEntries(allowed.flatMap(key => {
    const value = key === 'options' ? field.options ?? [] : field[key];
    return value === undefined ? [] : [[key,value]];
  }));
}
function hasOnlyKeys(field,allowed) { return Object.keys(field).every(key => allowed.includes(key)); }

async function screenshot(page, name) {
  for (const section of ['variants', 'parameters', 'examples', 'integration']) {
    const element = page.locator(`#model-${section}`);
    await element.evaluate(node => node.scrollIntoView({ block: 'start', behavior: 'instant' }));
    await element.screenshot({ path: path.join(output, `${name}-${section}.png`), animations: 'disabled' });
  }
  await page.evaluate(() => { document.activeElement?.blur(); scrollTo({ top: 0, behavior: 'instant' }); });
  await page.screenshot({ path: path.join(output, `${name}.png`), fullPage: true, animations: 'disabled' });
  await page.screenshot({ path: path.join(output, `${name}-viewport.png`), fullPage: false, animations: 'disabled' });
}
try {
  for (const slug of ['gpt-image-2', 'seedance-2-5', 'suno-api', 'gpt-5-6']) for (const viewport of [{ width: 1440, height: 1080 }, { width: 390, height: 844 }]) {
    const device = viewport.width === 390 ? 'mobile' : 'desktop';
    await check(`${slug} ${device}: all anchors, document structure, examples and API readiness`, () => visit({slug,locale:'en',viewport}, async (page, expected, t) => {
      const links = await navigation(page, t, true);
      const table = await parameterTable(page, expected, t);
      const content = await pageContent(page, expected, t);
      await screenshot(page, `after-${slug}-en-${device}`);
      return { links, table, content };
    }));
  }
  await check('GPT-5.6 variant cards update request, mapping, selection, hash and focus', () => visit({slug:'gpt-5-6',locale:'en',viewport:{ width: 1440, height: 1080 }}, async (page, expected) => {
    const changes = [];
    for (const variant of expected.variants) {
      const article = page.locator('#model-variants article').filter({ has: page.getByRole('heading', { name: variant.label, exact: true }) });
      await article.getByRole('button').click();
      await expect(article.getByRole('button')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator('#cms-input-prompt')).toBeFocused();
      await expect(page).toHaveURL(/#model-playground$/);
      const request = JSON.parse(await page.locator('#model-playground pre').first().innerText());
      assert.equal(request.variantKey, variant.key);
      await expect(page.locator('#model-playground dl code')).toHaveText(variant.modelId);
      changes.push({ key: variant.key, modelId: variant.modelId });
    }
    return changes;
  }));
  for (const locale of locales) await check(`${locale}: translated parameter reference, direction and mobile overflow`, () => visit({slug:'gpt-image-2',locale,viewport:{ width: 390, height: 844 }}, async (page, expected, t) => {
    const links = await navigation(page, t, false);
    const table = await parameterTable(page, expected, t);
    if (['en', 'zh', 'ja', 'ar'].includes(locale)) await screenshot(page, `after-gpt-image-2-${locale}-mobile`);
    return { links, table };
  }));
  for (const locale of ['en', 'zh', 'ar']) for (const viewport of [{ width: 1440, height: 1080 }, { width: 390, height: 844 }]) {
    const device = viewport.width === 390 ? 'mobile' : 'desktop';
    await check(`${locale} ${device}: axe WCAG 2.2 AA and incomplete review`, () => visit({slug:'gpt-image-2',locale,viewport}, async (page) => {
      const analysis = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
      const file = `axe-${locale}-${device}.json`;
      await writeFile(path.join(output, file), JSON.stringify(analysis, null, 2));
      assert.deepEqual(analysis.violations.map(item => ({ id: item.id, nodes: item.nodes })), []);
      const incompleteReview = await reviewScrollableContrast({ page, analysis, AxeBuilder, output, name: `structure-${locale}-${device}` });
      await screenshot(page, `after-gpt-image-2-${locale}-${device}`);
      return { axeVersion: analysis.testEngine.version, passes: analysis.passes.length, violations: 0, originalIncompleteRules: analysis.incomplete.length, incompleteReview, report: file };
    }));
  }
  await check('localhost clipboard: page export retains parameter values and explicit contract boundary', () => visit({slug:'kling-3-0-motion-control',locale:'zh',viewport:{ width: 1440, height: 1080 }}, async (page, expected, t) => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: values.origin });
    await page.getByRole('button', { name: t.copyContent, exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: t.copied })).toBeVisible();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok(copied.includes(t.parameterNotice));
    const blocks = copied.split('\n\n').flatMap(block => { try { return [JSON.parse(block)]; } catch { return []; } });
    const reference = blocks.find(block => block.scope === 'page-form-request-mapping');
    assert.ok(reference, 'Copied page includes the parameter reference object');
    assert.equal(reference.isFinalModelApiContract, false);
    const allowed = ['name', 'label', 'type', 'required', 'defaultValue', 'options', 'min', 'max', 'step'];
    const expectedFields = expected.playground.fields.map(field => exportedField(field,allowed));
    assert.deepEqual(reference.fields, expectedFields);
    assert.ok(reference.fields.some(field => field.options?.length > 0), 'Real seeded page exercises enum label and value export');
    assert.ok(reference.fields.every(field => hasOnlyKeys(field,allowed)));
    await writeFile(path.join(output, 'copied-page-parameter-reference.json'), JSON.stringify(reference, null, 2));
    return { scope: reference.scope, isFinalModelApiContract: reference.isFinalModelApiContract, fieldCount: reference.fields.length, localizedNotice: true, clipboardContext: 'isolated Chromium, localhost permission only' };
  }));
  await check('localhost mock only: parameter error, correction and generated=false response', () => visit({slug:'gpt-image-2',locale:'en',viewport:{ width: 1440, height: 1080 }}, async (page, expected, t) => {
    await page.locator('#cms-input-prompt').fill('');
    await page.getByRole('button', { name: t.previewRequest }).click();
    await expect(page.locator('#cms-input-prompt')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#cms-input-prompt')).toBeFocused();
    await expect(page.getByRole('button', { name: t.copyRequest })).toBeDisabled();
    await page.locator('#model-examples').getByRole('button', { name: t.loadExample }).click();
    const responsePromise = page.waitForResponse(response => response.url() === `${values.origin}/api/model-playground/mock` && response.request().method() === 'POST');
    await page.getByRole('button', { name: t.previewRequest }).click();
    const response = await responsePromise;
    assert.equal(response.status(), 200);
    const data = await response.json();
    assert.equal(data.mode, 'mock');
    assert.equal(data.generated, false);
    assert.equal(data.request.inputs.prompt, expected.examples[0].prompt);
    await expect(page.locator('#model-playground form [role="status"]')).toHaveText(t.mockComplete);
    return { status: response.status(), mode: data.mode, generated: data.generated };
  }));
} finally { await browser.close(); }
process.exitCode = reports.some(report => report.status === 'failed') ? 1 : 0;
