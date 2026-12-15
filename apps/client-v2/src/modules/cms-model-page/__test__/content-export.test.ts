import { expect, test } from 'vitest';
import { contentAsText } from '../content-utils';
import { createModelPage } from './model-page-fixture';

test.each(['reference', 'own-confirmed'] as const)(
  'copying %s content preserves variants, examples, billing basis and integration details',
  (kind) => {
    const page = createModelPage();
    page.variants.push({
      key: 'fast',
      label: 'Fast iteration',
      modelId: 'orbit-fast',
      description: 'Shorter draft turnaround.',
    });
    page.examples[0].settings = { duration: 8, audio: false, ratio: '16:9' };
    page.examples[0].mediaUrl = 'https://example.org/sample.mp4';
    page.examples[0].posterUrl = 'https://example.org/poster.webp';
    page.examples[0].alt = 'Ocean sample preview';
    page.pricing = {
      kind,
      note: 'Billing depends on processed input.',
      sourceLabel: 'Public pricing',
      sourceUrl: 'https://example.org/pricing',
      observedAt: '2026-10-23',
      rows: [
        {
          label: 'Text input',
          amount: 0.125,
          currency: 'USD',
          unitCode: 'input-token',
          unit: 'tokens',
          unitQuantity: 1000,
          variantKey: 'fast',
          conditions: 'Excludes cached input.',
        },
      ],
    };
    page.integration = {
      title: 'Integrate Orbit',
      body: 'Prepare your service.',
      docsUrl: 'https://example.org/docs',
      steps: [{ title: 'Retrieve results', body: 'Persist the task identifier.' }],
    };
    page.relatedModels = [{ slug: 'lunar', label: 'Lunar model', description: 'Longer clips.' }];
    page.publicSources = [
      { label: 'Release notes', url: 'https://example.org/releases', checkedAt: '2026-10-22' },
    ];
    const text = contentAsText(page);
    for (const expected of [
      'Orbit model',
      'A model page from approved content.',
      'Service activation is pending.',
      'A complete public model overview.',
      'Fast iteration',
      'orbit-fast',
      'Shorter draft turnaround.',
      'Stored example',
      'An editable example.',
      'A calm ocean',
      '"duration": 8',
      '"audio": false',
      '"ratio": "16:9"',
      'https://example.org/sample.mp4',
      'https://example.org/poster.webp',
      'Ocean sample preview',
      kind,
      'Text input',
      '0.125 USD',
      '1000 input-token',
      'fast',
      'Excludes cached input.',
      'Public pricing',
      'https://example.org/pricing',
      '2026-10-23',
      'Retrieve results',
      'Persist the task identifier.',
      'https://example.org/docs',
      'Lunar model',
      '/lunar',
      'Longer clips.',
      'Release notes',
      'https://example.org/releases',
      '2026-10-22',
    ]) {
      expect(text).toContain(expected);
    }
  },
);

test('copying unconfirmed pricing never exports speculative amounts or conditions', () => {
  const page = createModelPage();
  page.pricing.rows = [
    {
      label: 'Speculative quote',
      amount: 9876.54,
      currency: 'USD',
      unitCode: 'request',
      unit: 'request',
      unitQuantity: 1,
      conditions: 'Unapproved discount',
    },
  ];
  const text = contentAsText(page);
  expect(text).toContain('Pricing awaits confirmation.');
  expect(text).not.toContain('Speculative quote');
  expect(text).not.toContain('9876.54');
  expect(text).not.toContain('Unapproved discount');
});

test('copying public content ignores extra private DTO fields and unsafe resource links', () => {
  const page = createModelPage();
  const raw = Object.assign(page, {
    editorialNotes: 'PRIVATE_REVIEW_NOTE',
    evidence: [{ claim: 'PRIVATE_CLAIM' }],
    translationReview: { reviewer: 'PRIVATE_REVIEWER' },
    sharedFactsHash: 'PRIVATE_HASH',
  });
  Object.assign(page.examples[0], { internalJob: 'PRIVATE_JOB' });
  page.integration.docsUrl = 'javascript:alert(1)';
  page.examples[0].mediaUrl = 'data:text/html,unsafe';
  page.publicSources = [
    { label: 'Unsafe source', url: 'https://user:password@example.org', checkedAt: '' },
  ];
  page.relatedModels = [{ slug: '//outside.example', label: 'Unsafe related', description: '' }];
  const text = contentAsText(raw);
  expect(text).toContain('A calm ocean');
  expect(text).not.toMatch(/PRIVATE_|javascript:|data:text|password|outside\.example/);
});

test('copying example provenance and variant rules does not expose private fields or unsafe source links', () => {
  const page = createModelPage();
  page.examples[0].provenance = Object.assign(
    {
      kind: 'illustration' as const,
      sourceLabel: 'Editorial source',
      sourceUrl: 'javascript:alert(1)',
    },
    { internalReview: 'PRIVATE_PROVENANCE_REVIEW' },
  );
  page.variants[0].inputConstraints = [
    Object.assign({ field: 'width', min: 256 }, { internalReview: 'PRIVATE_VARIANT_REVIEW' }),
  ];
  const text = contentAsText(page);
  expect(text).toContain('Editorial source');
  expect(text).not.toMatch(/PRIVATE_|javascript:/);
});

test('copied related model links use the current page language', () => {
  const page = createModelPage();
  page.locale = 'ja';
  page.relatedModels = [{ slug: 'lunar', label: 'Lunar', description: '' }];
  expect(contentAsText(page)).toContain('/ja/models/lunar');
});

test('copying excludes removed input parameters and scenario constraints while retaining public badges', () => {
  const page = createModelPage();
  page.hero.badges = [{ label: 'Reviewed capability badge' }];
  page.playground.fields = [
    {
      name: 'removedParameter',
      label: 'Removed input label',
      type: 'text',
      required: true,
      defaultValue: 'Removed default value',
    },
  ];
  page.variants[0].inputConstraints = [{ field: 'removedParameter', required: true }];
  const text = contentAsText(page);
  expect(text).toContain('Reviewed capability badge');
  expect(text).not.toMatch(/removedParameter|Removed input label|Removed default value/);
});
