import { beforeEach, expect, test, vi } from 'vitest';
import { ContentReadError, readPublicEnvelope } from '../../../../../lib/content/server';
import { getModelFooterGroups } from '../../../server';
import {
  publishedEnvelopeFixture,
  publishedModelFixture,
  publishedPageFixture,
} from '../../../testing/published-model';

vi.mock('../../../../../lib/content/server', async (original) => ({
  ...(await original<object>()),
  readPublicEnvelope: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(readPublicEnvelope).mockReset();
});

function response(
  category: string,
  titles: string[],
  { label = category, page = 1, limit = 100, total = titles.length } = {},
) {
  const offset = (page - 1) * limit;
  const models = titles.slice(offset, offset + limit).map((title, index) => ({
    ...publishedModelFixture(),
    id: `00000000-0000-4000-8000-${String(offset + index + 1).padStart(12, '0')}`,
    slug: `${category}-${offset + index + 1}`,
    category: { key: category, name: label, id: '00000000-0000-4000-8000-000000000517' },
    title,
  }));
  const publication = publishedPageFixture(models, { page, limit, totalDocs: total });
  const data = {
    ...publication,
    facets: {
      ...publication.facets,
      categories: total > 0 ? [{ value: category, label, count: total }] : [],
    },
  };
  return { ...publishedEnvelopeFixture(data, 'zh'), data };
}

test('footer independently queries every CMS category with a bounded page and preserves localized publication order', async () => {
  vi.mocked(readPublicEnvelope).mockImplementation((_path, query) => {
    if (query?.category === 'text')
      return Promise.resolve(response('text', ['乙模型', '甲模型'], { label: '文本模型' }));
    if (query?.category === 'embedding')
      return Promise.resolve(response('embedding', ['向量模型'], { label: '嵌入模型' }));
    return Promise.resolve(response(String(query?.category), []));
  });
  expect(await getModelFooterGroups('zh')).toEqual([
    {
      category: 'text',
      label: '文本模型',
      models: [
        { slug: 'text-1', name: '乙模型' },
        { slug: 'text-2', name: '甲模型' },
      ],
    },
    {
      category: 'embedding',
      label: '嵌入模型',
      models: [{ slug: 'embedding-1', name: '向量模型' }],
    },
  ]);
  const queries = vi
    .mocked(readPublicEnvelope)
    .mock.calls.map(([path, query]) => ({ path, ...query }));
  expect(queries).toEqual([
    {
      path: '/v1/public/models',
      locale: 'zh',
      page: 1,
      pageSize: 100,
      sort: 'order',
      category: 'text',
    },
    {
      path: '/v1/public/models',
      locale: 'zh',
      page: 1,
      pageSize: 100,
      sort: 'order',
      category: 'image',
    },
    {
      path: '/v1/public/models',
      locale: 'zh',
      page: 1,
      pageSize: 100,
      sort: 'order',
      category: 'video',
    },
    {
      path: '/v1/public/models',
      locale: 'zh',
      page: 1,
      pageSize: 100,
      sort: 'order',
      category: 'audio',
    },
    {
      path: '/v1/public/models',
      locale: 'zh',
      page: 1,
      pageSize: 100,
      sort: 'order',
      category: 'embedding',
    },
  ]);
});

test('the footer includes all models after the eighth entry and across CMS page boundaries', async () => {
  const titles = Array.from({ length: 102 }, (_, index) => `文本模型 ${index + 1}`);
  vi.mocked(readPublicEnvelope).mockImplementation((_path, query) => {
    if (query?.category === 'text')
      return Promise.resolve(
        response('text', titles, {
          label: '文本',
          page: Number(query.page),
          limit: Number(query.pageSize),
        }),
      );
    if (query?.category === 'video')
      return Promise.resolve(
        response('video', ['视频一'], { label: '视频', limit: Number(query.pageSize) }),
      );
    return Promise.resolve(response(String(query?.category), []));
  });
  const groups = await getModelFooterGroups('zh');
  expect(groups.map((group) => [group.category, group.models.length])).toEqual([
    ['text', 102],
    ['video', 1],
  ]);
  expect(groups[0].models.map((model) => model.name)).toEqual(titles);
  expect(groups[0].models.at(-1)?.slug).toBe('text-102');
  expect(vi.mocked(readPublicEnvelope).mock.calls).toHaveLength(6);
});

test.each(['changed total', 'repeated slug', 'repeated id', 'unavailable'])(
  'a later page with %s cannot publish a partial category or hide other groups',
  async (problem) => {
    const titles = Array.from({ length: 101 }, (_, index) => `模型 ${index + 1}`);
    vi.mocked(readPublicEnvelope).mockImplementation((_path, query) => {
      if (query?.category === 'video') return Promise.resolve(response('video', ['视频']));
      if (query?.category !== 'text') return Promise.resolve(response(String(query?.category), []));
      if (query.page === 1) return Promise.resolve(response('text', titles));
      if (problem === 'unavailable') return Promise.reject(new ContentReadError('unavailable'));
      const next = response('text', problem === 'changed total' ? [...titles, '新增'] : titles, {
        page: 2,
      });
      if (problem === 'repeated slug') next.data.models[0].slug = 'text-1';
      if (problem === 'repeated id')
        next.data.models[0].id = '00000000-0000-4000-8000-000000000001';
      return Promise.resolve(next);
    });
    expect(await getModelFooterGroups('zh')).toEqual([
      { category: 'video', label: 'video', models: [{ slug: 'video-1', name: '视频' }] },
    ]);
  },
);

test.each(['configuration', 'unavailable', 'invalid-response'] as const)(
  '%s CMS failures omit only the affected category without fabricated models',
  async (reason) => {
    vi.mocked(readPublicEnvelope).mockImplementation((_path, query) => {
      if (query?.category === 'image') return Promise.reject(new ContentReadError(reason));
      if (query?.category === 'text')
        return Promise.resolve(response('text', ['已发布模型'], { label: '文本' }));
      return Promise.resolve(response(String(query?.category), []));
    });
    expect(await getModelFooterGroups('zh')).toEqual([
      { category: 'text', label: '文本', models: [{ slug: 'text-1', name: '已发布模型' }] },
    ]);
  },
);

test.each(['empty', 'unavailable'])(
  '%s model catalogs leave the footer directory empty',
  async (state) => {
    vi.mocked(readPublicEnvelope).mockImplementation(() => {
      if (state === 'unavailable') return Promise.reject(new ContentReadError('unavailable'));
      return Promise.resolve(response('text', []));
    });
    expect(await getModelFooterGroups('zh')).toEqual([]);
  },
);

test.each(['missing-label', 'wrong-category'])(
  'a %s CMS result cannot create a misleading category',
  async (state) => {
    vi.mocked(readPublicEnvelope).mockImplementation((_path, query) => {
      if (query?.category !== 'text') return Promise.resolve(response(String(query?.category), []));
      const envelope = response('text', ['模型']);
      if (state === 'wrong-category')
        envelope.data.models = response('image', ['模型']).data.models;
      if (state === 'missing-label') envelope.data.facets = publishedPageFixture([]).facets;
      return Promise.resolve(envelope);
    });
    expect(await getModelFooterGroups('zh')).toEqual([]);
  },
);

test('unexpected programming errors remain visible instead of becoming empty CMS content', async () => {
  vi.mocked(readPublicEnvelope).mockRejectedValue(new Error('unexpected failure'));
  await expect(getModelFooterGroups('zh')).rejects.toThrow('unexpected failure');
});

test('a recovered category appears on the next request even with transport caching enabled', async () => {
  vi.stubEnv('ONEASTER_PUBLIC_CACHE_MS', '30000');
  let imageAvailable = false;
  vi.mocked(readPublicEnvelope).mockImplementation((_path, query) => {
    const category = String(query?.category);
    if (category === 'image' && !imageAvailable)
      return Promise.reject(new ContentReadError('unavailable'));
    return Promise.resolve(
      response(category, ['text', 'image'].includes(category) ? [`${category} model`] : []),
    );
  });
  try {
    expect((await getModelFooterGroups('zh')).map((group) => group.category)).toEqual(['text']);
    imageAvailable = true;
    expect((await getModelFooterGroups('zh')).map((group) => group.category)).toEqual([
      'text',
      'image',
    ]);
  } finally {
    vi.unstubAllEnvs();
  }
});
