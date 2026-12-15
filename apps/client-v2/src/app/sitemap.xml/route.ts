import { readSiteOrigin } from '../../lib/config/site-origin';
import { ContentReadError } from '../../lib/content/server';
import { readSitemapFiles } from '../_seo/read-sitemap.server';
import {
  serializeSitemapIndex,
  sitemapResponse,
  unavailableSitemap,
} from '../_seo/serialize-sitemap';

export async function GET() {
  const origin = readSiteOrigin();
  if (!origin) return unavailableSitemap();
  try {
    const entries = (await readSitemapFiles(origin)).map((file) => `${origin}/sitemap-${file}`);
    return sitemapResponse(serializeSitemapIndex(entries));
  } catch (error) {
    if (!(error instanceof ContentReadError)) throw error;
    return unavailableSitemap();
  }
}
