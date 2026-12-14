import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fixtureId } from './content-fixtures';

export const BLOG_E2E_TAG_GUIDES = '11111111-1111-4111-8111-111111111111';
export const BLOG_E2E_TAG_RELEASES = '22222222-2222-4222-8222-222222222222';
export const BLOG_E2E_LONG_MODEL_ID = `unlisted-${'x'.repeat(191)}`;
export const BLOG_E2E_PREVIEW_GRANT = 'blog-e2e-preview-grant-'.padEnd(64, 'b');

function fixtureMedia(input: {
  kind: 'developer' | 'model';
  bindingSeed: number;
  mediaSeed: number;
  alt: string;
}) {
  const bytes = readFileSync(`scripts/content-e2e/fixtures/${input.kind}.png`);
  const bindingId = fixtureId(input.bindingSeed);
  return {
    bindingId,
    mediaDocumentId: fixtureId(input.mediaSeed),
    url: `/v1/public/media/${bindingId}`,
    mimeType: 'image/png',
    bytes: bytes.byteLength,
    digest: createHash('sha256').update(bytes).digest('hex'),
    width: 32,
    height: 32,
    alt: input.alt,
  };
}

interface FixtureArticle {
  id: string;
  versionId: string;
  slug: string;
  title: string;
  summary: string;
  tags: { id: string; title: string }[];
  cover: ReturnType<typeof fixtureMedia>;
  publishedAt: string;
  updatedAt: string;
  readingTimeMinutes: number;
  body: { version: 1; children: Record<string, unknown>[] };
  media: Record<string, ReturnType<typeof fixtureMedia>>;
  relations: Record<string, unknown>;
  seo: {
    title: string;
    description: string;
    canonicalPath: string;
    allowIndex: boolean;
    image: ReturnType<typeof fixtureMedia>;
  };
  translations: {
    locale: string;
    slug: string;
    canonicalPath: string;
    updatedAt: string;
    allowIndex: boolean;
  }[];
}

function englishTitle(index: number) {
  if (index === 1) return 'Unified Model Routing Architecture';
  if (index === 2) return 'Featured: Scaling Multi-Provider Inference';
  return `OneAster Engineering Note ${index}`;
}

function englishTranslations(index: number, slug: string, updatedAt: string) {
  const base = {
    locale: 'en',
    slug,
    canonicalPath: `/en/blog/${slug}`,
    updatedAt,
    allowIndex: true,
  };
  if (index !== 1) return [base];
  return [
    base,
    {
      locale: 'zh',
      slug: '路由实践',
      canonicalPath: '/zh/blog/%E8%B7%AF%E7%94%B1%E5%AE%9E%E8%B7%B5',
      updatedAt,
      allowIndex: true,
    },
  ];
}

const ENGLISH_INTRO_BLOCKS: Record<string, unknown>[] = [
  { type: 'heading', level: 2, children: [{ type: 'text', text: 'Architecture Overview' }] },
  {
    type: 'paragraph',
    children: [
      {
        type: 'text',
        text: 'OneAster normalizes model routing across providers with transparent failover.',
      },
    ],
  },
  {
    type: 'codeBlock',
    language: 'typescript',
    code: 'const client = createOneAsterClient({ apiKey: process.env.ONEASTER_API_KEY });',
  },
  {
    type: 'quote',
    children: [
      {
        type: 'paragraph',
        children: [{ type: 'text', text: 'Keep client contracts stable while upgrading models.' }],
      },
    ],
  },
];

function priceBlock(...modelIds: string[]) {
  return { type: 'article-block-model-price', version: '2', payload: { modelIds } };
}

const ENGLISH_OUTRO_BLOCKS: Record<string, unknown>[] = [
  { type: 'heading', level: 3, children: [{ type: 'text', text: 'Deployment Checklist' }] },
  {
    type: 'list',
    kind: 'check',
    children: [
      { type: 'listItem', checked: true, children: [{ type: 'text', text: 'Configure API key' }] },
      {
        type: 'listItem',
        checked: false,
        children: [{ type: 'text', text: 'Enable fallback rules' }],
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        type: 'link',
        presentation: 'button',
        url: '/models',
        children: [{ type: 'text', text: 'Explore Models' }],
      },
    ],
  },
];

function englishBody(inlineMediaDocumentId: string, pricing: boolean) {
  const components = pricing
    ? [
        priceBlock(
          'runway',
          'gpt-6-sol',
          'nano-banana-pro',
          BLOG_E2E_LONG_MODEL_ID,
          'article/failed-price',
          'article/unconfirmed-video',
        ),
        { type: 'article-block-example', version: '1', payload: {} },
        priceBlock('nano-banana-pro'),
      ]
    : [];
  return {
    version: 1 as const,
    children: [
      ...ENGLISH_INTRO_BLOCKS,
      { type: 'media', collection: 'media', id: inlineMediaDocumentId },
      ...components,
      ...ENGLISH_OUTRO_BLOCKS,
      ...Array.from({ length: 10 }, () => ({
        type: 'paragraph',
        children: [
          {
            type: 'text',
            text: 'Deployments can route traffic between model providers and monitor latency. '.repeat(
              8,
            ),
          },
        ],
      })),
    ],
  };
}

function createEnglishArticle(index: number): FixtureArticle {
  const slug = index === 1 ? 'oneaster-routing-guide' : `editorial-post-${index}`;
  const title = englishTitle(index);
  const summary =
    index === 1
      ? 'How OneAster routes chat, image, and audio requests with predictable latency.'
      : `Production lessons and benchmarks from release cycle ${index}.`;
  const isGuide = index % 2 === 1;
  const tag = isGuide
    ? { id: BLOG_E2E_TAG_GUIDES, title: 'Guides' }
    : { id: BLOG_E2E_TAG_RELEASES, title: 'Releases' };
  const cover = fixtureMedia({
    kind: isGuide ? 'model' : 'developer',
    bindingSeed: isGuide ? 302 : 301,
    mediaSeed: 900 + index,
    alt: `Cover for ${title}`,
  });
  const inlineImage = fixtureMedia({
    kind: 'developer',
    bindingSeed: 301,
    mediaSeed: 950 + index,
    alt: 'Routing latency benchmark chart',
  });
  const publishedAt = `2026-11-${String(28 - index).padStart(2, '0')}T08:00:00.000Z`;
  const updatedAt = `2026-11-${String(28 - index).padStart(2, '0')}T09:00:00.000Z`;
  return {
    id: fixtureId(900 + index),
    versionId: fixtureId(940 + index),
    slug,
    title,
    summary,
    tags: [tag],
    cover,
    publishedAt,
    updatedAt,
    readingTimeMinutes: 3 + (index % 4),
    body: englishBody(inlineImage.mediaDocumentId, index === 2),
    media: { cover, 'body.children.4': inlineImage },
    relations: {},
    seo: {
      title,
      description: summary,
      canonicalPath: `/en/blog/${slug}`,
      allowIndex: true,
      image: cover,
    },
    translations: englishTranslations(index, slug, updatedAt),
  };
}

function createChineseArticle(): FixtureArticle {
  const cover = fixtureMedia({
    kind: 'model',
    bindingSeed: 302,
    mediaSeed: 991,
    alt: 'OneAster 路由架构配图',
  });
  const updatedAt = '2026-11-27T09:00:00.000Z';
  return {
    id: fixtureId(901),
    versionId: fixtureId(981),
    slug: '路由实践',
    title: 'OneAster 多模型路由实践',
    summary: '统一接口实现低延迟多模型调用与自动容灾。',
    tags: [{ id: BLOG_E2E_TAG_GUIDES, title: '教程' }],
    cover,
    publishedAt: '2026-11-27T08:00:00.000Z',
    updatedAt,
    readingTimeMinutes: 4,
    body: {
      version: 1,
      children: [
        { type: 'heading', level: 2, children: [{ type: 'text', text: '核心架构' }] },
        { type: 'paragraph', children: [{ type: 'text', text: '通过单一密钥调度多种前沿模型。' }] },
      ],
    },
    media: { cover },
    relations: {},
    seo: {
      title: 'OneAster 多模型路由实践',
      description: '统一接口实现低延迟多模型调用与自动容灾。',
      canonicalPath: '/zh/blog/%E8%B7%AF%E7%94%B1%E5%AE%9E%E8%B7%B5',
      allowIndex: true,
      image: cover,
    },
    translations: englishTranslations(1, 'oneaster-routing-guide', updatedAt),
  };
}

export function createPreviewBlogArticle(): FixtureArticle {
  const cover = fixtureMedia({
    kind: 'model',
    bindingSeed: 302,
    mediaSeed: 995,
    alt: 'Draft preview cover',
  });
  const updatedAt = '2026-12-01T09:00:00.000Z';
  return {
    id: fixtureId(995),
    versionId: fixtureId(996),
    slug: 'draft-blog-preview',
    title: 'Unpublished Draft Article Preview',
    summary: 'Private draft visible only with a short-lived preview grant.',
    tags: [{ id: BLOG_E2E_TAG_RELEASES, title: 'Releases' }],
    cover,
    publishedAt: updatedAt,
    updatedAt,
    readingTimeMinutes: 2,
    body: {
      version: 1,
      children: [
        { type: 'heading', level: 2, children: [{ type: 'text', text: 'Draft Notes' }] },
        priceBlock('nano-banana-pro'),
        priceBlock('nano-banana-pro', 'nano-banana-pro'),
        { type: 'article-block-example', version: '1', payload: {} },
        { type: 'paragraph', children: [{ type: 'text', text: 'Preview draft body copy.' }] },
      ],
    },
    media: { cover },
    relations: {},
    seo: {
      title: 'Unpublished Draft Article Preview',
      description: 'Private draft visible only with a short-lived preview grant.',
      canonicalPath: '/en/blog/draft-blog-preview',
      allowIndex: false,
      image: cover,
    },
    translations: [],
  };
}

function summarize(article: FixtureArticle) {
  return {
    id: article.id,
    versionId: article.versionId,
    slug: article.slug,
    title: article.title,
    summary: article.summary,
    tags: article.tags,
    cover: article.cover,
    publishedAt: article.publishedAt,
    updatedAt: article.updatedAt,
    readingTimeMinutes: article.readingTimeMinutes,
  };
}

export function blogFixtureArticles(locale: string): FixtureArticle[] {
  if (locale === 'zh') return [createChineseArticle()];
  if (locale === 'en' || locale === 'ar') {
    const articles = Array.from({ length: 13 }, (_, index) => createEnglishArticle(index + 1));
    if (locale === 'ar') {
      return articles.slice(0, 3).map((article) => ({
        ...article,
        seo: { ...article.seo, canonicalPath: `/ar/blog/${article.slug}` },
        translations: [
          {
            locale: 'ar',
            slug: article.slug,
            canonicalPath: `/ar/blog/${article.slug}`,
            updatedAt: article.updatedAt,
            allowIndex: true,
          },
        ],
      }));
    }
    return articles;
  }
  return [];
}

export function queryBlogFixtureCatalog(locale: string, params: URLSearchParams) {
  const all = blogFixtureArticles(locale);
  const tag = params.get('tag') ?? undefined;
  const q = params.get('q')?.trim().toLowerCase() ?? '';
  const page = Number(params.get('page') ?? '1');
  const pageSize = Number(params.get('pageSize') ?? '12');

  const queryMatched = q
    ? all.filter(
        (article) =>
          article.title.toLowerCase().includes(q) || article.summary.toLowerCase().includes(q),
      )
    : all;
  const filtered = tag
    ? queryMatched.filter((article) => article.tags.some((item) => item.id === tag))
    : queryMatched;
  const facetMap = new Map<string, { id: string; title: string; count: number }>();
  for (const article of all) {
    for (const item of article.tags) {
      const existing = facetMap.get(item.id);
      if (existing) existing.count += 1;
      else facetMap.set(item.id, { id: item.id, title: item.title, count: 1 });
    }
  }
  const tags = [...facetMap.values()].toSorted((a, b) => a.title.localeCompare(b.title, 'en'));
  const start = (page - 1) * pageSize;
  return {
    posts: filtered.slice(start, start + pageSize).map(summarize),
    pagination: {
      page,
      pageSize,
      total: filtered.length,
      totalPages: Math.ceil(filtered.length / pageSize),
    },
    facets: { tags },
  };
}

export function findBlogFixtureDetail(locale: string, slug: string) {
  const all = blogFixtureArticles(locale);
  const post = all.find((article) => article.slug === slug);
  if (!post) return null;
  const related = all
    .filter((article) => article.id !== post.id)
    .slice(0, 3)
    .map(summarize);
  return { post, related };
}
