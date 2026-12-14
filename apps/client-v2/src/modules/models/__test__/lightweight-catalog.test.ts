import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { readPublicEnvelope } from '../../../lib/content/server';
import { getPublishedModels } from '../server';
import { publishedEnvelopeFixture, publishedModelFixture, publishedPageFixture } from '../testing';

vi.mock('../../../lib/content/server', async (original) => ({
  ...(await original<object>()),
  readPublicEnvelope: vi.fn(),
}));
beforeEach(() => {
  vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'https://cms.example.test');
  vi.mocked(readPublicEnvelope).mockReset();
});
afterEach(() => vi.unstubAllEnvs());

test.each([true, false])(
  'catalog accepts the CMS lightweight %s card without requiring detail fields',
  async (withExamples) => {
    const card = {
      ...publishedModelFixture(),
      parameterReference: null,
      content: {},
      showcase: [],
      ...(withExamples ? {} : { requestExamples: [] }),
    };
    vi.mocked(readPublicEnvelope).mockResolvedValue(
      publishedEnvelopeFixture(publishedPageFixture([card])),
    );
    const { signal } = new AbortController();
    const page = await getPublishedModels('en', {}, { signal });
    expect(page.docs).toHaveLength(1);
    expect(page.docs[0]).not.toHaveProperty('requestExamples');
    expect(page.docs[0]).toMatchObject({
      id: '00000000-0000-4000-8000-000000000001',
      modelId: 'local-demo/demo-orion-text-v1',
    });
    expect(readPublicEnvelope).toHaveBeenCalledExactlyOnceWith(
      '/v1/public/models',
      {
        locale: 'en',
        page: 1,
        pageSize: 20,
      },
      signal,
    );
  },
);
