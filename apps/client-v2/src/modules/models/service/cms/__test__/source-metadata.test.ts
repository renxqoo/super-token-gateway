import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { readPublicEnvelope } from '../../../../../lib/content/server';
import { getPublishedModel } from '../../../server';
import { publishedEnvelopeFixture, publishedModelFixture } from '../../../testing';

vi.mock('../../../../../lib/content/server', async (original) => ({
  ...(await original<object>()),
  readPublicEnvelope: vi.fn(),
}));
beforeEach(() => {
  vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'https://cms.example.test');
  vi.mocked(readPublicEnvelope).mockReset();
});
afterEach(() => vi.unstubAllEnvs());

async function read(content: unknown, versionKind: unknown = null) {
  const model = { ...publishedModelFixture(), content, versionKind };
  vi.mocked(readPublicEnvelope).mockResolvedValue(publishedEnvelopeFixture({ model, related: [] }));
  return getPublishedModel('en', 'demo-orion-text-v1');
}

test('a native empty optional content group retains a model without invented narrative or sources', async () => {
  const model = await read({});
  expect(model.overview).toBeNull();
  expect(model.strengths).toBeNull();
  expect(model.limitations).toBeNull();
  expect(model.useCases).toEqual([]);
  expect(model.selectionAdvice).toBeNull();
  expect(model.heroIntro).toBeNull();
  expect(model.faq).toEqual([]);
  expect(model.sources).toEqual({ facts: [], translation: [] });
});
test('nullable public provenance metadata and omitted supports remain valid instead of erasing a source', async () => {
  const model = await read({
    sources: [{ id: 'test', title: 'Editor reference', url: null, kind: null, accessedAt: null }],
    faq: [{ question: 'Where is the reference?', answer: 'Contact the editor.' }],
  });
  expect(model.sources.facts).toEqual([
    {
      id: 'test',
      title: 'Editor reference',
      url: null,
      kind: null,
      accessedAt: null,
      supports: [],
    },
  ]);
  expect(model.faq).toEqual([
    { question: 'Where is the reference?', answer: 'Contact the editor.', sourceUrl: null },
  ]);
});
test.each([null, 'rolling', 'snapshot'])(
  'the public %s version kind remains separate from nullable prose metadata',
  async (versionKind) => {
    expect((await read({ sources: [], faq: [] }, versionKind)).versionKind).toBe(versionKind);
  },
);
test.each([
  { url: 'javascript:alert(1)' },
  { kind: 3 },
  { accessedAt: '2026-02-30T00:00:00Z' },
  { supports: 'usage' },
])('invalid provenance metadata cannot become a published source: %j', async (change) => {
  await expect(read({ sources: [{ title: 'Reference', ...change }] })).rejects.toMatchObject({
    reason: 'invalid-response',
  });
});
test('an invented model version kind is rejected through the public model reader', async () => {
  await expect(read({}, 'invented')).rejects.toMatchObject({ reason: 'invalid-response' });
});
