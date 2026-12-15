import {
  getInterfaceLanguages,
  getInterfaceMessages,
  getInterfacePublication,
} from '../../i18n/server';
import { readSiteOrigin } from '../../lib/config/site-origin';
import { ContentReadError, readAvailableContent } from '../../lib/content/server';
import { getPublishedSite } from '../../modules/site/server';
import { getPublishedModelIndex } from '../../modules/models/server';
import { getPublishedBlogCatalog } from '../../modules/blog/server';
import { serializeLlms } from './serialize-llms';

export async function GET() {
  try {
    const origin = readSiteOrigin();
    if (!origin) throw new ContentReadError('configuration');
    const { defaultLocale } = await getInterfaceLanguages();
    const site = await getPublishedSite(defaultLocale);
    if (!site) throw new ContentReadError('unavailable');
    const [messages, index, publication, blog] = await Promise.all([
      getInterfaceMessages(defaultLocale),
      getPublishedModelIndex(defaultLocale),
      getInterfacePublication(defaultLocale),
      readAvailableContent(getPublishedBlogCatalog(defaultLocale, { pageSize: 10 })),
    ]);
    if (index.status !== 'available') throw new ContentReadError('unavailable');
    return new Response(
      serializeLlms({
        site,
        navigationMenu: publication.navigationMenus['site-header'],
        messages,
        models: index.models,
        posts: blog?.posts ?? [],
        legalLinks: publication.legalLinks,
        locale: defaultLocale,
        origin,
      }),
      { headers: responseHeaders(true) },
    );
  } catch (error) {
    if (!(error instanceof ContentReadError)) throw error;
    return new Response('Published content is unavailable\n', {
      status: 503,
      headers: responseHeaders(false),
    });
  }
}

function responseHeaders(cacheable: boolean) {
  return {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': cacheable ? 'public, max-age=60, stale-while-revalidate=300' : 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
}
