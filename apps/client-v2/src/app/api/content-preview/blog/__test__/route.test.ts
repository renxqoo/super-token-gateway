import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContentReadError } from '../../../../../lib/content/server';
import { readBlogPreviewPage } from '../../../../../modules/blog/server';
import { createBlogDetail } from '../../../../../modules/blog/testing';
import { GET } from '../route';

vi.mock('../../../../../modules/blog/server', async (original) => ({
  ...(await original<object>()),
  readBlogPreviewPage: vi.fn(),
}));

const grant = 'blog-preview-grant-'.padEnd(64, 'p');
const slug = 'oneaster-routing-guide';

function request(extra = '') {
  return new Request(
    `https://app.example/api/content-preview/blog?${new URLSearchParams({ slug, locale: 'en', grant })}${extra}`,
  );
}

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'https://cms.example');
  vi.stubEnv('ONEASTER_APP_ORIGIN', 'https://app.example');
  const detail = createBlogDetail();
  vi.mocked(readBlogPreviewPage)
    .mockReset()
    .mockResolvedValue({
      ...detail,
      locale: 'en',
      preview: true,
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      maxAge: 300,
    });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('GET /api/content-preview/blog', () => {
  it('sets a short-lived HttpOnly preview cookie and redirects 303 to the blog post without the grant', async () => {
    const response = await GET(request());
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(`https://app.example/blog/${slug}`);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('set-cookie')).toContain(`oneaster.content-preview=${grant}`);
    expect(response.headers.get('set-cookie')).toContain('HttpOnly');
  });

  it('rejects malformed, missing, or extra parameters with 401 before calling CMS', async () => {
    for (const url of [
      'https://app.example/api/content-preview/blog?slug=a&locale=en',
      `https://app.example/api/content-preview/blog?slug=${slug}&locale=en&grant=${grant}&extra=1`,
      `https://app.example/api/content-preview/blog?slug=../bad&locale=en&grant=${grant}`,
    ]) {
      const response = await GET(new Request(url));
      expect(response.status).toBe(401);
      expect(response.headers.get('set-cookie')).toBeNull();
    }
    expect(readBlogPreviewPage).not.toHaveBeenCalled();
  });

  it('maps rejected, not-found, and unavailable CMS errors to 401, 404, and 503', async () => {
    vi.mocked(readBlogPreviewPage).mockRejectedValueOnce(new ContentReadError('rejected'));
    expect((await GET(request())).status).toBe(401);

    vi.mocked(readBlogPreviewPage).mockRejectedValueOnce(new ContentReadError('not-found'));
    expect((await GET(request())).status).toBe(404);

    vi.mocked(readBlogPreviewPage).mockRejectedValueOnce(new ContentReadError('unavailable'));
    expect((await GET(request())).status).toBe(503);
  });
});
