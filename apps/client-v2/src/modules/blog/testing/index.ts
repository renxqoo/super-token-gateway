import type { PublicRichText } from '../../../components/content';
import type {
  PublishedBlogCatalog,
  PublishedBlogDetail,
  PublishedBlogPost,
  PublishedBlogPostSummary,
  PublishedBlogTagFacet,
} from '../blog-contract';

export const BLOG_TAG_GUIDES_ID = '11111111-1111-4111-8111-111111111111';
export const BLOG_TAG_RELEASES_ID = '22222222-2222-4222-8222-222222222222';
export const BLOG_MEDIA_DOC_ID = '33333333-3333-4333-8333-333333333333';
export const BLOG_BINDING_ID = '44444444-4444-4444-8444-444444444444';
export const BLOG_INLINE_MEDIA_ID = '55555555-5555-4555-8555-555555555555';
export const BLOG_INLINE_BINDING_ID = '66666666-6666-4666-8666-666666666666';

const DIGEST = 'a'.repeat(64);

export function blogId(seed: number): string {
  return `00000000-0000-4000-8000-${String(seed).padStart(12, '0')}`;
}

export function createRawMedia(
  overrides: Partial<{
    bindingId: string;
    mediaDocumentId: string;
    url: string;
    mimeType: string;
    alt: string;
    width: number | null;
    height: number | null;
  }> = {},
) {
  const bindingId = overrides.bindingId ?? BLOG_BINDING_ID;
  return {
    bindingId,
    mediaDocumentId: overrides.mediaDocumentId ?? BLOG_MEDIA_DOC_ID,
    url: overrides.url ?? `/v1/public/media/${bindingId}`,
    mimeType: overrides.mimeType ?? 'image/png',
    bytes: 1024,
    digest: DIGEST,
    width: overrides.width === undefined ? 1200 : overrides.width,
    height: overrides.height === undefined ? 630 : overrides.height,
    alt: overrides.alt ?? 'Routing architecture diagram',
  };
}

export function createRawBlogSummary(
  seed = 1,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: blogId(seed),
    versionId: blogId(100 + seed),
    slug: `post-${seed}`,
    title: `Editorial Post ${seed}`,
    summary: `Summary for editorial post ${seed}.`,
    tags: [{ id: BLOG_TAG_GUIDES_ID, title: 'Guides' }],
    cover: createRawMedia(),
    publishedAt: `2026-11-${String(10 + seed).padStart(2, '0')}T08:00:00.000Z`,
    updatedAt: `2026-11-${String(10 + seed).padStart(2, '0')}T09:00:00.000Z`,
    readingTimeMinutes: 4,
    ...overrides,
  };
}

export function createRawBlogPost(
  locale = 'en',
  slug = 'oneaster-routing-guide',
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const summary = createRawBlogSummary(1, { slug });
  const preview = overrides.preview === true;
  const coverUrl = preview
    ? `/v1/preview/media/${BLOG_BINDING_ID}`
    : `/v1/public/media/${BLOG_BINDING_ID}`;
  const inlineUrl = preview
    ? `/v1/preview/media/${BLOG_INLINE_BINDING_ID}`
    : `/v1/public/media/${BLOG_INLINE_BINDING_ID}`;
  const cover = createRawMedia({ url: coverUrl });
  const inlineMedia = createRawMedia({
    bindingId: BLOG_INLINE_BINDING_ID,
    mediaDocumentId: BLOG_INLINE_MEDIA_ID,
    url: inlineUrl,
    alt: 'Latency chart',
    width: 1400,
    height: 700,
  });
  return {
    ...summary,
    cover,
    body: {
      version: 1,
      children: [
        { type: 'heading', level: 2, children: [{ type: 'text', text: 'Architecture Overview' }] },
        {
          type: 'paragraph',
          children: [{ type: 'text', text: 'Route requests across providers seamlessly.' }],
        },
        {
          type: 'codeBlock',
          language: 'typescript',
          code: 'const response = await oneaster.chat.create({ model: "gpt-5" });',
        },
        {
          type: 'quote',
          children: [
            {
              type: 'paragraph',
              children: [{ type: 'text', text: 'Unified keys simplify multi-model operations.' }],
            },
          ],
        },
        { type: 'media', collection: 'media', id: BLOG_INLINE_MEDIA_ID },
        { type: 'heading', level: 3, children: [{ type: 'text', text: 'Next Steps' }] },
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
      ],
    },
    media: {
      cover,
      'body.children.4': inlineMedia,
    },
    relations: {},
    seo: {
      title: String(summary.title),
      description: String(summary.summary),
      canonicalPath: `/${locale}/blog/${slug}`,
      allowIndex: !preview,
      image: cover,
    },
    translations: preview
      ? []
      : [
          {
            locale,
            slug,
            canonicalPath: `/${locale}/blog/${slug}`,
            updatedAt: String(summary.updatedAt),
            allowIndex: true,
          },
        ],
    ...overrides,
  };
}

export function createBlogSummary(
  seed = 1,
  overrides: Partial<PublishedBlogPostSummary> = {},
): PublishedBlogPostSummary {
  return {
    id: blogId(seed),
    versionId: blogId(100 + seed),
    slug: `post-${seed}`,
    title: `Editorial Post ${seed}`,
    summary: `Summary for editorial post ${seed}.`,
    tags: [{ id: BLOG_TAG_GUIDES_ID, title: 'Guides' }],
    cover: {
      url: `https://cms.example.test/v1/public/media/${BLOG_BINDING_ID}`,
      alt: `Cover ${seed}`,
      decorative: false,
      width: 1200,
      height: 630,
      mimeType: 'image/png',
    },
    publishedAt: `2026-11-${String(10 + seed).padStart(2, '0')}T08:00:00.000Z`,
    updatedAt: `2026-11-${String(10 + seed).padStart(2, '0')}T09:00:00.000Z`,
    readingTimeMinutes: 4,
    ...overrides,
  };
}

export function createBlogCatalog(
  posts: PublishedBlogPostSummary[],
  overrides: Partial<{
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
    tags: PublishedBlogTagFacet[];
  }> = {},
): PublishedBlogCatalog {
  const pageSize = overrides.pageSize ?? 12;
  const total = overrides.total ?? posts.length;
  return {
    posts,
    pagination: {
      page: overrides.page ?? 1,
      pageSize,
      total,
      totalPages: overrides.totalPages ?? Math.ceil(total / pageSize),
    },
    facets: {
      tags: overrides.tags ?? [
        { id: BLOG_TAG_GUIDES_ID, title: 'Guides', count: 2 },
        { id: BLOG_TAG_RELEASES_ID, title: 'Releases', count: 1 },
      ],
    },
  };
}

export function createBlogDetail(
  overrides: Partial<PublishedBlogPost> = {},
  related: PublishedBlogPostSummary[] = [],
): PublishedBlogDetail {
  const body: PublicRichText = {
    version: 1,
    children: [
      { type: 'heading', level: 2, children: [{ type: 'text', text: 'Architecture Overview' }] },
      {
        type: 'paragraph',
        children: [{ type: 'text', text: 'Route requests across providers seamlessly.' }],
      },
      {
        type: 'codeBlock',
        language: 'typescript',
        code: 'const response = await oneaster.chat.create({ model: "gpt-5" });',
      },
      {
        type: 'quote',
        children: [
          {
            type: 'paragraph',
            children: [{ type: 'text', text: 'Unified keys simplify multi-model operations.' }],
          },
        ],
      },
      {
        type: 'media',
        collection: 'media',
        id: BLOG_INLINE_MEDIA_ID,
        asset: {
          url: `https://cms.example.test/v1/public/media/${BLOG_INLINE_BINDING_ID}`,
          mimeType: 'image/png',
          alt: 'Latency chart',
          width: 1400,
          height: 700,
        },
      },
      { type: 'heading', level: 3, children: [{ type: 'text', text: 'Next Steps' }] },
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
      {
        type: 'paragraph',
        children: [
          {
            type: 'link',
            presentation: 'button',
            url: 'https://docs.oneaster.ai/quickstart',
            children: [{ type: 'text', text: 'Read API Docs' }],
          },
        ],
      },
    ],
  };
  const summary = createBlogSummary(1, { slug: 'oneaster-routing-guide' });
  const post: PublishedBlogPost = {
    ...summary,
    body,
    seo: {
      title: summary.title,
      description: summary.summary,
      canonicalPath: '/en/blog/oneaster-routing-guide',
      allowIndex: true,
      image: summary.cover ?? undefined,
    },
    translations: [
      {
        locale: 'en',
        slug: 'oneaster-routing-guide',
        canonicalPath: '/en/blog/oneaster-routing-guide',
        allowIndex: true,
        contentUpdatedAt: summary.updatedAt,
      },
      {
        locale: 'zh',
        slug: 'oneaster-routing-zh',
        canonicalPath: '/zh/blog/oneaster-routing-zh',
        allowIndex: true,
        contentUpdatedAt: summary.updatedAt,
      },
    ],
    ...overrides,
  };
  return { post, related };
}
