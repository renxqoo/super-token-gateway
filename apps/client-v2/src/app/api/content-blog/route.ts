import { ContentReadError } from '../../../lib/content/server';
import { getPublishedBlogCatalog, readPublishedBlogQuery } from '../../../modules/blog/server';
import { isModelLocale } from '../../../modules/model-content';

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  try {
    if ([...params.keys()].some((key) => params.getAll(key).length !== 1))
      throw new ContentReadError('rejected');
    const locale = params.get('locale');
    if (!isModelLocale(locale)) throw new ContentReadError('rejected');
    params.delete('locale');
    const query = readPublishedBlogQuery(Object.fromEntries(params));
    const catalog = await getPublishedBlogCatalog(locale, query, {
      signal: request.signal,
    });
    return Response.json(catalog, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const status = error instanceof ContentReadError && error.reason === 'rejected' ? 400 : 503;
    return Response.json(
      { error: 'blog_unavailable' },
      { status, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
