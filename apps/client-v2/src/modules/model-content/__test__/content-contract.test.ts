import { expect, test } from 'vitest';
import { getModelContentHref, getModelContentRoute, isModelContentSlug } from '../content-paths';
import { parseModelPageContent } from '../parse-model-content';
import { validatePlaygroundInputs } from '../playground-validation';
import { modelPageFixture } from '../testing/model-page';

test('canonical language routes round-trip without simplifying Traditional Chinese', () => {
  for (const locale of ['en', 'zh', 'zh-TW', 'sv-SE', 'ar-u-nu-arab']) {
    const path = getModelContentHref('model-v1', locale);
    expect(getModelContentRoute(path)).toEqual({ locale, slug: 'model-v1' });
  }
  expect(getModelContentHref('model-v1', 'zh-TW')).toBe('/zh-TW/models/model-v1');
  expect(getModelContentRoute('/zh-tw/models/model-v1')).toBeNull();
  expect(getModelContentRoute('/en_US/models/model-v1')).toBeNull();
  expect(getModelContentRoute('/en/model-v1/extra')).toBeNull();
  for (const slug of ['../login', 'https://evil.com', 'model/name'])
    expect(isModelContentSlug(slug)).toBe(false);
});

test('public DTO projection drops editorial fields and rejects executable resource URLs', () => {
  const page = modelPageFixture();
  const projected = parseModelPageContent({
    ...page,
    editorialNotes: 'PRIVATE',
    credentials: 'PRIVATE',
    hero: { ...page.hero, internal: 'PRIVATE' },
  });
  expect(JSON.stringify(projected)).not.toContain('PRIVATE');
  expect(() =>
    parseModelPageContent({ ...page, seo: { ...page.seo, imageUrl: 'javascript:alert(1)' } }),
  ).toThrow();
  expect(() =>
    parseModelPageContent({ ...page, pricing: { kind: 'reference', note: '', rows: [] } }),
  ).toThrow();
  expect(
    parseModelPageContent({ ...page, variants: [], defaultVariantKey: '' }, true).variants,
  ).toEqual([]);
});

test('playground validation rejects missing text, unknown inputs, invalid variants and unsupported ranges', () => {
  const page = modelPageFixture();
  expect(
    validatePlaygroundInputs(page, { prompt: '   ', count: 6, supplier: 'secret' }, 'invalid'),
  ).toEqual({
    ok: false,
    errors: { variantKey: 'variant', supplier: 'unknown', prompt: 'required', count: 'range' },
  });
  expect(
    validatePlaygroundInputs(
      page,
      { prompt: 'Example', count: 1.5, quality: 'premium', sound: 'yes' },
      'standard',
    ),
  ).toEqual({ ok: false, errors: { count: 'step', quality: 'option', sound: 'type' } });
  expect(validatePlaygroundInputs(page, { prompt: 'Example' }, 'standard')).toEqual({
    ok: true,
    variantKey: 'standard',
    inputs: { prompt: 'Example', count: 1, sound: false },
  });
  expect(validatePlaygroundInputs(page, { prompt: 'x'.repeat(12001) }, 'standard').ok).toBe(false);
});

test('reference URLs cannot target local services and validation never fetches them', () => {
  const page = modelPageFixture();
  for (const reference of [
    'http://public.com/a',
    'https://127.0.0.1/a',
    'https://[::1]/a',
    'https://localhost/a',
    'https://dev.internal/a',
    'https://user:password@public.com/a',
  ])
    expect(validatePlaygroundInputs(page, { prompt: 'Example', reference }, 'standard').ok).toBe(
      false,
    );
  expect(
    validatePlaygroundInputs(
      page,
      { prompt: 'Example', reference: 'https://images.public.com/sample.png' },
      'standard',
    ).ok,
  ).toBe(true);
});

test('unknown prototype property input cannot disappear from validation errors', () => {
  const inputs: unknown = JSON.parse('{"prompt":"Example","__proto__":"value"}');
  const result = validatePlaygroundInputs(modelPageFixture(), inputs, 'standard');
  expect(result.ok).toBe(false);
  if (!result.ok) expect(Object.hasOwn(result.errors, '__proto__')).toBe(true);
});

test('pricing preserves localized units while requiring stable unit codes and source evidence', () => {
  const page = modelPageFixture();
  const pricing = {
    kind: 'own-confirmed',
    note: '',
    sourceLabel: 'Official',
    sourceUrl: 'https://oneaster.com/pricing',
    observedAt: '2026-10-22',
    rows: [
      {
        label: 'Video',
        amount: 1,
        currency: 'USD',
        unitCode: 'video-second',
        unit: '秒',
        unitQuantity: 1,
        conditions: '',
      },
    ],
  };
  expect(parseModelPageContent({ ...page, pricing }).pricing.rows[0]?.unit).toBe('秒');
  expect(() =>
    parseModelPageContent({ ...page, pricing: { ...pricing, sourceUrl: undefined } }),
  ).toThrow();
  expect(() =>
    parseModelPageContent({
      ...page,
      pricing: { ...pricing, rows: [{ ...pricing.rows[0], unitCode: 'unknown' }] },
    }),
  ).toThrow();
});

test('partial row evidence and a price above the agreed original-price discount are rejected', () => {
  const page = modelPageFixture();
  const pricing = {
    kind: 'own-confirmed',
    note: '',
    discountPercent: 10,
    sourceLabel: 'Provider',
    sourceUrl: 'https://provider.example/pricing',
    observedAt: '2026-10-23',
    rows: [
      {
        label: 'Image',
        amount: 0.0315,
        listAmount: 0.035,
        currency: 'USD',
        unitCode: 'image',
        unit: 'image',
        unitQuantity: 1,
        conditions: '1K',
        sourceLabel: 'Provider',
        sourceUrl: 'https://provider.example/model',
        observedAt: '2026-10-23',
      },
    ],
  };
  expect(parseModelPageContent({ ...page, pricing }).pricing.rows[0]?.sourceLabel).toBe('Provider');
  expect(() =>
    parseModelPageContent({
      ...page,
      pricing: { ...pricing, rows: [{ ...pricing.rows[0], observedAt: undefined }] },
    }),
  ).toThrow('Invalid CMS pricing source');
  expect(() =>
    parseModelPageContent({
      ...page,
      pricing: { ...pricing, rows: [{ ...pricing.rows[0], amount: 0.035 }] },
    }),
  ).toThrow('Invalid CMS model contract');
});

test('CMS canonical documentation anchors retain the regional route locale', () => {
  const locale = 'zh-TW';
  const page = modelPageFixture();
  page.locale = locale;
  page.integration.docsUrl = `/${locale}/models/${page.slug}#model-integration`;
  expect(parseModelPageContent(page).integration.docsUrl).toBe(
    '/zh-TW/models/sample-model#model-integration',
  );
});

test.each([
  '/en/sample-model#model-integration',
  '//evil.test/models/sample-model#model-integration',
  '/en/models/sample-model?token=secret#model-integration',
  '/en/models/../sample-model#model-integration',
])('noncanonical or unsafe relative docs links are rejected: %s', (docsUrl) => {
  const page = modelPageFixture();
  page.integration.docsUrl = docsUrl;
  expect(() => parseModelPageContent(page)).toThrow();
});
