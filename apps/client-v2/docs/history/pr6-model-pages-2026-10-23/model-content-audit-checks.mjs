import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import { reviewScrollableContrast } from './review-scrollable-contrast.mjs';

export async function sourceCompleteness(cms, {locales,sources}) {
  const expectedCounts = {};
  for (const locale of locales) {
    const response = await cms.get(`/api/model-pages/public?language=${locale}`);
    assert.equal(response.status(), 200);
    const {pages} = await response.json();
    const expected = sources.get(locale).filter((item) => item.reviewStatus === 'source-verified' && item.translationReview.status === 'reviewed');
    assert.equal(pages.length, expected.length, `${locale} real published count`);
    for (const record of expected) {
      const page = pages.find((item) => item.slug === record.slug);
      assert.ok(page, `${locale}/${record.slug} is present`);
      assert.equal(page.hero.summary, record.hero.summary, `${locale}/${record.slug} saved translation`);
      for (const field of record.playground.fields) {
        const savedField = page.playground.fields.find((item) => item.name === field.name);
        assert.ok(savedField, `${locale}/${record.slug}/${field.name} field is present`);
        assert.equal(savedField.defaultValue, field.defaultValue, `${locale}/${record.slug}/${field.name} primitive default survives real JSON persistence`);
      }
      assert.equal(page.locale, locale);
      assert.equal(page.publishedTranslations.length, locales.length);
      for (const key of ['editorialNotes', 'evidence', 'translationReview', 'sharedFactsHash']) assert.ok(!(key in page), `private ${key} must not enter DTO`);
    }
    expectedCounts[locale] = pages.length;
  }
  assert.equal(Object.values(expectedCounts).reduce((total, count) => total + count, 0), 684);
  return { records: 684, models: 38, locales: expectedCounts };
}


export async function productionSitemap(origin, metadataOrigin, {request,locales,sources,route,draftSlug,output}) {
  const api = await request.newContext({ baseURL: origin });
  try {
    const response = await api.get('/sitemap.xml');
    assert.equal(response.status(), 200);
    const xml = await response.text();
    const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1].replaceAll('&amp;', '&'));
    const expected = ['/', '/models', '/docs'].map((location) => new URL(location, metadataOrigin).href);
    for (const locale of locales) for (const record of sources.get(locale)) {
      if (record.reviewStatus === 'source-verified' && record.translationReview.status === 'reviewed' && !record.seo.noindex)
        expected.push(new URL(route(record.slug, locale), metadataOrigin).href);
    }
    assert.deepEqual(new Set(urls), new Set(expected));
    assert.equal(urls.length, 687);
    assert.equal(urls.some((url) => url.endsWith(`/${draftSlug}`)), false);
    const robots = await api.get('/robots.txt');
    assert.equal(robots.status(), 200);
    const directives = await robots.text();
    assert.match(directives, /^Allow: \/$/m);
    assert.match(directives, /^Disallow: \/api\//m);
    assert.ok(directives.includes(`Sitemap: ${metadataOrigin}/sitemap.xml`));
    await writeFile(path.join(output, 'production-sitemap.xml'), xml);
    await writeFile(path.join(output, 'production-robots.txt'), directives);
    return { urls: urls.length, draftsExcluded: true };
  } finally { await api.dispose(); }
}


export async function accessibilityAcceptance(options, {browser,check,route,publicSlug,output,AxeBuilder}) {
  for (const locale of ['en', 'zh', 'ar']) for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    const device = viewport.width === 390 ? 'mobile' : 'desktop';
    await check(`${options.name}: ${locale} ${device} WCAG 2.2 AA automated accessibility`, async () => {
      const context = await browser.newContext({ viewport });
      try {
        const page = await context.newPage();
        await page.goto(`${options.origin}${route(publicSlug, locale)}`, { waitUntil: 'networkidle' });
        const analysis = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
        const reportPath = path.join(output, `${options.name}-axe-${locale}-${device}.json`);
        await writeFile(reportPath, JSON.stringify(analysis, null, 2));
        assert.deepEqual(analysis.violations.map((item) => ({ id: item.id, impact: item.impact, description: item.description, nodes: item.nodes.map((node) => ({ target: node.target, summary: node.failureSummary })) })), []);
        const incompleteReview = await reviewScrollableContrast({ page, analysis, AxeBuilder, output, name: `${options.name}-${locale}-${device}` });
        return { axeVersion: analysis.testEngine.version, passedRules: analysis.passes.length, incompleteRules: analysis.incomplete.map((item) => item.id), incompleteReview, report: path.basename(reportPath) };
      } finally { await context.close(); }
    });
  }
}


export async function performanceAcceptance(origin, {browser,check,route,publicSlug,output}) {
  for (const locale of ['en', 'zh', 'ar']) for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    const device = viewport.width === 390 ? 'mobile' : 'desktop';
    await check(`production: ${locale} ${device} measured LCP, CLS and navigation timing`, async () => {
      const context = await browser.newContext({ viewport });
      try {
        const page = await context.newPage();
        await page.addInitScript(() => {
          window.oneasterAcceptanceMetrics = { lcp: null, cls: 0, clsSession: 0, clsStart: 0, clsLast: 0, lcpElement: null };
          new PerformanceObserver((entries) => {
            const latest = entries.getEntries().at(-1);
            window.oneasterAcceptanceMetrics.lcp = latest.startTime;
            window.oneasterAcceptanceMetrics.lcpElement = latest.element?.tagName ?? null;
          }).observe({ type: 'largest-contentful-paint', buffered: true });
          new PerformanceObserver((entries) => {
            const metrics = window.oneasterAcceptanceMetrics;
            for (const entry of entries.getEntries()) {
              if (entry.hadRecentInput) continue;
              if (entry.startTime - metrics.clsLast > 1000 || entry.startTime - metrics.clsStart > 5000) {
                metrics.clsStart = entry.startTime;
                metrics.clsSession = 0;
              }
              metrics.clsSession += entry.value;
              metrics.clsLast = entry.startTime;
              metrics.cls = Math.max(metrics.cls, metrics.clsSession);
            }
          }).observe({ type: 'layout-shift', buffered: true });
        });
        const response = await page.goto(`${origin}${route(publicSlug, locale)}`, { waitUntil: 'networkidle' });
        assert.equal(response.status(), 200);
        await page.waitForTimeout(1500);
        const metrics = await page.evaluate(() => {
          const [navigation] = performance.getEntriesByType('navigation');
          return { lcpMs: window.oneasterAcceptanceMetrics.lcp, cls: window.oneasterAcceptanceMetrics.cls, lcpElement: window.oneasterAcceptanceMetrics.lcpElement,
            ttfbMs: navigation.responseStart - navigation.requestStart, domContentLoadedMs: navigation.domContentLoadedEventEnd,
            loadMs: navigation.loadEventEnd, transferBytes: navigation.transferSize, decodedBodyBytes: navigation.decodedBodySize };
        });
        await writeFile(path.join(output, `production-performance-${locale}-${device}.json`), JSON.stringify({
          locale, viewport, environment: 'Localhost production Next.js, fresh browser context, no CPU or network throttling; mobile viewport is not a physical mobile device', ...metrics,
        }, null, 2));
        assert.ok(typeof metrics.lcpMs === 'number' && metrics.lcpMs > 0, 'LCP observer must return a real measurement');
        assert.ok(metrics.lcpMs <= 2500, `Local lab LCP ${metrics.lcpMs} ms exceeds 2500 ms`);
        assert.ok(metrics.cls <= 0.1, `CLS ${metrics.cls} exceeds 0.1`);
        return metrics;
      } finally { await context.close(); }
    });
  }
}
