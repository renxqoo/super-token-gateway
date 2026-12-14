import { ContentReadError } from '../../../lib/content/server';
import { readSiteOrigin } from '../../../lib/config/site-origin';
import {
  readSitemap,
  readSitemapBucket,
  sitemapBuckets,
  sitemapSections,
} from '../../_seo/read-sitemap.server';
import {
  serializeSitemap,
  sitemapResponse,
  unavailableSitemap,
} from '../../_seo/serialize-sitemap';

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const file =
    sitemapSections.find((name) => id === `${name}.xml`) ??
    sitemapBuckets.find((bucket) => id === `${bucket}.xml`);
  if (file === undefined) return new Response('Not found', { status: 404 });
  const origin = readSiteOrigin();
  if (!origin) return unavailableSitemap();
  try {
    const entries =
      typeof file === 'number'
        ? await readSitemapBucket(origin, file)
        : (await readSitemap(origin))[file];
    return sitemapResponse(serializeSitemap(entries));
  } catch (error) {
    if (!(error instanceof ContentReadError)) throw error;
    return unavailableSitemap();
  }
}
