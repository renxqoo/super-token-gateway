import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ContentReadError } from '../../../../lib/content/server';
import { getPublishedBlogCatalog } from '../../../../modules/blog/server';
import {
  BLOG_TAG_GUIDES_ID,
  createBlogCatalog,
  createBlogSummary,
} from '../../../../modules/blog/testing';
import { GET } from '../route';

vi.mock('../../../../modules/blog/server', async (original) => ({
  ...(await original<object>()),
  getPublishedBlogCatalog: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(getPublishedBlogCatalog).mockReset();
});

describe('GET /api/content-blog', () => {
  it('returns published catalog JSON with no-store header and forwards cancellation', async () => {
    const catalog = createBlogCatalog([createBlogSummary(1)]);
    vi.mocked(getPublishedBlogCatalog).mockResolvedValueOnce(catalog);
    const response = await GET(
      new Request(
        `https://app.example/api/content-blog?locale=en&tag=${BLOG_TAG_GUIDES_ID}&q=routing&page=2&pageSize=6`,
      ),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual(catalog);
    expect(getPublishedBlogCatalog).toHaveBeenCalledWith(
      'en',
      { tag: BLOG_TAG_GUIDES_ID, q: 'routing', page: 2, pageSize: 6 },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('rejects duplicate, missing locale, or malformed parameters with 400', async () => {
    for (const query of [
      '',
      'locale=en&locale=zh',
      'locale=../bad',
      'locale=en&tag=invalid',
      'locale=en&extra=1',
    ]) {
      const response = await GET(new Request(`https://app.example/api/content-blog?${query}`));
      expect(response.status).toBe(400);
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
    expect(getPublishedBlogCatalog).not.toHaveBeenCalled();
  });

  it('returns 503 when upstream content delivery is unavailable', async () => {
    vi.mocked(getPublishedBlogCatalog).mockRejectedValueOnce(new ContentReadError('unavailable'));
    const response = await GET(new Request('https://app.example/api/content-blog?locale=en'));
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ error: 'blog_unavailable' });
  });
});
