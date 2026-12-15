import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContentReadError } from '../../../lib/content/server';
import { configureContentTransport } from '../../../lib/testing/configure-content-transport';
import { parseBlogCatalog, parseBlogDetail } from '../service/parse-blog.server';
import {
  getPublishedBlogCatalog,
  getPublishedBlogPost,
  readBlogPreviewPage,
} from '../service/read-blog.server';
import {
  BLOG_BINDING_ID,
  BLOG_INLINE_BINDING_ID,
  BLOG_TAG_GUIDES_ID,
  createRawBlogPost,
  createRawBlogSummary,
  createRawMedia,
} from '../testing';

configureContentTransport();

function readRequestUrl(input: Parameters<typeof fetch>[0]) {
  if (typeof input === 'string') return new URL(input);
  if (input instanceof URL) return input;
  return new URL(input.url);
}

describe('blog server parser and reader', () => {
  const previousOrigin = process.env.ONEASTER_CONTENT_ORIGIN;

  beforeEach(() => {
    process.env.ONEASTER_CONTENT_ORIGIN = 'https://cms.example.test';
  });

  afterEach(() => {
    if (previousOrigin === undefined) delete process.env.ONEASTER_CONTENT_ORIGIN;
    else process.env.ONEASTER_CONTENT_ORIGIN = previousOrigin;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('parses valid blog catalog responses and rejects inconsistent pagination', () => {
    const raw = {
      posts: [createRawBlogSummary(1), createRawBlogSummary(2)],
      pagination: { page: 1, pageSize: 12, total: 2, totalPages: 1 },
      facets: { tags: [{ id: BLOG_TAG_GUIDES_ID, title: 'Guides', count: 2 }] },
    };
    const parsed = parseBlogCatalog(raw, { page: 1, pageSize: 12 });
    expect(parsed.posts).toHaveLength(2);
    expect(parsed.posts[0]?.cover?.url).toBe(
      `https://cms.example.test/v1/public/media/${BLOG_BINDING_ID}`,
    );
    expect(() =>
      parseBlogCatalog(
        { ...raw, pagination: { page: 1, pageSize: 12, total: 5, totalPages: 1 } },
        { page: 1, pageSize: 12 },
      ),
    ).toThrow(ContentReadError);
  });

  it('parses detail responses, rejects self-related posts and non-image covers', () => {
    const post = createRawBlogPost('en', 'oneaster-routing-guide');
    const detail = parseBlogDetail(
      { post, related: [createRawBlogSummary(2)] },
      { locale: 'en', slug: 'oneaster-routing-guide' },
    );
    expect(detail.post.slug).toBe('oneaster-routing-guide');
    expect(detail.related).toHaveLength(1);
    expect(() =>
      parseBlogDetail(
        { post, related: [createRawBlogSummary(1)] },
        { locale: 'en', slug: 'oneaster-routing-guide' },
      ),
    ).toThrow(ContentReadError);
    expect(() =>
      parseBlogDetail(
        {
          post: { ...post, cover: createRawMedia({ mimeType: 'video/mp4' }) },
          related: [],
        },
        { locale: 'en', slug: 'oneaster-routing-guide' },
      ),
    ).toThrow(ContentReadError);
  });

  it('rejects a price block whose model ID contains a C1 control character', () => {
    const slug = 'oneaster-routing-guide';
    const post = createRawBlogPost('en', slug, {
      body: {
        version: 1,
        children: [
          {
            type: 'article-block-model-price',
            version: '2',
            payload: { modelIds: ['vendor/\u0085model'] },
          },
        ],
      },
    });
    const { body } = parseBlogDetail({ post, related: [] }, { locale: 'en', slug }).post;
    expect(body.children).toEqual([{ type: 'extension', block: { type: 'invalid' } }]);
  });

  it('requests the published catalog filters and article detail through the content transport', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((input) => {
      const url = readRequestUrl(input);
      if (url.pathname === '/v1/public/blog') {
        expect(url.searchParams.get('locale')).toBe('en');
        expect(url.searchParams.get('tag')).toBe(BLOG_TAG_GUIDES_ID);
        expect(Object.fromEntries(url.searchParams)).toEqual({
          locale: 'en',
          tag: BLOG_TAG_GUIDES_ID,
          page: '1',
          pageSize: '12',
        });
        return Promise.resolve(
          Response.json({
            contractVersion: 'oneaster-public.v3',
            locale: 'en',
            revision: 'a'.repeat(64),
            data: {
              posts: [createRawBlogSummary(1)],
              pagination: { page: 1, pageSize: 12, total: 1, totalPages: 1 },
              facets: { tags: [{ id: BLOG_TAG_GUIDES_ID, title: 'Guides', count: 1 }] },
            },
          }),
        );
      }
      if (url.pathname === '/v1/public/blog/oneaster-routing-guide') {
        return Promise.resolve(
          Response.json({
            contractVersion: 'oneaster-public.v3',
            locale: 'en',
            revision: 'a'.repeat(64),
            data: {
              post: createRawBlogPost('en', 'oneaster-routing-guide'),
              related: [],
            },
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const catalog = await getPublishedBlogCatalog('en', { tag: BLOG_TAG_GUIDES_ID });
    expect(catalog.posts).toHaveLength(1);
    const detail = await getPublishedBlogPost('en', 'oneaster-routing-guide');
    expect(detail.post.title).toBe('Editorial Post 1');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reads preview blog posts with Bearer auth, rewrites preview media URLs, and enforces expiry bounds', async () => {
    const expiresAt = new Date(Date.now() + 300_000).toISOString();
    const grant = 'valid-preview-grant-token-'.padEnd(64, 'g');
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce((_input, init) => {
        const headers = new Headers(init?.headers);
        expect(headers.get('authorization')).toBe(`Bearer ${grant}`);
        return Promise.resolve(
          new Response(
            JSON.stringify({
              contractVersion: 'oneaster-public.v3',
              locale: 'en',
              revision: 'a'.repeat(64),
              data: {
                post: createRawBlogPost('en', 'draft-preview', { preview: true }),
                related: [],
              },
            }),
            {
              status: 200,
              headers: {
                'Content-Type': 'application/json',
                'X-Preview-Expires-At': expiresAt,
              },
            },
          ),
        );
      })
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            contractVersion: 'oneaster-public.v3',
            locale: 'en',
            revision: 'a'.repeat(64),
            data: {
              post: createRawBlogPost('en', 'draft-preview', { preview: true }),
              related: [],
            },
          }),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'X-Preview-Expires-At': new Date(Date.now() + 900_000).toISOString(),
            },
          },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);
    const preview = await readBlogPreviewPage('draft-preview', 'en', { grant });
    expect(preview.preview).toBe(true);
    expect(preview.post.cover?.url).toBe(`/api/content-preview/media/${BLOG_BINDING_ID}`);
    expect(preview.post.body.children[4]).toMatchObject({
      type: 'media',
      asset: { url: `/api/content-preview/media/${BLOG_INLINE_BINDING_ID}` },
    });
    await expect(readBlogPreviewPage('draft-preview', 'en', { grant })).rejects.toMatchObject({
      reason: 'rejected',
    });
  });
});
