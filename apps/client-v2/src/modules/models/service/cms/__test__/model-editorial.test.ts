import { expect, test } from 'vitest';
import { publishedCardFixture, publishedModelFixture } from '../../../testing/published-model';
import { parsePublishedModel } from '../parse-published-model.server';
import { parseModelRelations } from '../read-published-models.server';
const source = {
  id: 'lab',
  title: 'Test lab',
  kind: 'report',
  url: 'https://example.org/results',
  supports: ['quality', 'latency'],
};
const benchmark = {
  version: 1,
  children: [
    {
      type: 'paragraph',
      children: [{ type: 'text', text: 'First token: 124.2 ms', format: ['bold'] }],
    },
  ],
};
function parse(patch: Record<string, unknown>) {
  const model = publishedModelFixture();
  return parsePublishedModel(
    { ...model, content: { sources: [source], ...patch } },
    { locale: 'en', slug: 'demo-orion-text-v1' },
  );
}
test('landing page retains the task input, evidence and model-specific benefits', () => {
  const model = parse({
    useCases: [
      {
        title: 'Review',
        audience: 'Support',
        task: 'Summarize',
        input: 'Transcript',
        result: 'Issue list',
      },
    ],
    highlights: [
      {
        title: 'Latency',
        description: 'Measured first token',
        sourceId: 'lab',
        showcaseId: 'example',
      },
    ],
    benchmarks: benchmark,
    pricingNotes: [{ body: 'Input billed separately', sourceId: 'lab' }],
    platformBenefits: [{ title: 'Usage', description: 'Track spending' }],
  });
  expect(model.useCases[0]).toMatchObject({
    input: 'Transcript',
    result: 'Issue list',
    showcaseId: null,
  });
  expect(model.highlights[0]).toMatchObject({ sourceId: 'lab', showcaseId: 'example' });
  expect(model.benchmarks).toEqual(benchmark);
  expect(model.pricingNotes[0].body).toBe('Input billed separately');
  expect(model.platformBenefits[0]).toMatchObject({
    title: 'Usage',
    description: 'Track spending',
  });
  expect(model.sources.facts[0].supports).toContain('latency');
});
test('empty benefit rows are hidden without discarding adjacent titles', () => {
  const model = parse({
    platformBenefits: [
      { title: 'First' },
      { title: '  ', description: 'Unattached description' },
      { title: 'Third', description: '  ' },
    ],
  });
  expect(model.platformBenefits.map(({ title, description }) => [title, description])).toEqual([
    ['First', null],
    ['Third', null],
  ]);
});
test.each([
  { benchmarks: [{ metric: 'First token', value: 124.2, unit: 'ms' }] },
  { benchmarks: { version: 1, children: [{ type: 'text', text: 'Invalid root' }] } },
  { benchmarks: { version: 2, children: [] } },
])('rejects invalid benchmark documents %o', (content) => {
  expect(() => parse(content)).toThrow('invalid-response');
});
test('recommendation reasons stay attached to the intended entry when the comparison order differs', () => {
  const first = publishedCardFixture();
  const second = { ...first, slug: 'variant', id: '00000000-0000-4000-8000-000000000202' };
  const data = {
    related: [{ ...second, reason: 'Lower latency' }],
    variants: [second],
    comparisons: [first, second],
    comparisonDimensions: ['inputs', 'price'],
  };
  const result = parseModelRelations(data, '00000000-0000-4000-8000-000000000203');
  expect(result.related[0]).toMatchObject({ slug: 'variant', reason: 'Lower latency' });
  expect(result.comparisons.map((card) => card.slug)).toEqual(['demo-orion-text-v1', 'variant']);
  expect(result.variants[0].slug).toBe('variant');
  expect(() => parseModelRelations(data, second.id)).toThrow('invalid-response');
});

test.each([
  { documentationUrl: 'javascript:alert(1)' },
  { primaryCta: { label: 'Try', url: 'http://example.org' } },
  { secondaryCta: { url: 'https://example.org' } },
])('rejects unsafe or incomplete landing page links %o', (patch) => {
  expect(() => parse(patch)).toThrow();
});
