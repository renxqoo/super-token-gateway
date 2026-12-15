import type { MetadataRoute } from 'next';
import { ContentReadError } from '../../lib/content/server';

const urlSetStart =
  '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">';
const urlSetEnd = '</urlset>';
const maximumFileBytes = 50 * 1024 * 1024;

function sitemapEntryXml(entry: MetadataRoute.Sitemap[number]) {
  const modified =
    entry.lastModified instanceof Date ? entry.lastModified.toISOString() : entry.lastModified;
  const alternates = Object.entries(entry.alternates?.languages ?? {})
    .map(
      ([locale, url]) =>
        `<xhtml:link rel="alternate" hreflang="${xml(locale)}" href="${xml(String(url))}"/>`,
    )
    .join('');
  return `<url><loc>${xml(entry.url)}</loc>${modified ? `<lastmod>${xml(modified)}</lastmod>` : ''}${alternates}</url>`;
}

function visitSitemapXml(entries: MetadataRoute.Sitemap, append?: (row: string) => void) {
  let bytes = Buffer.byteLength(urlSetStart) + Buffer.byteLength(urlSetEnd);
  for (const entry of entries) {
    const row = sitemapEntryXml(entry);
    bytes += Buffer.byteLength(row);
    if (bytes > maximumFileBytes) return false;
    append?.(row);
  }
  return true;
}

export function fitsSitemapXml(entries: MetadataRoute.Sitemap) {
  return visitSitemapXml(entries);
}

export function serializeSitemap(entries: MetadataRoute.Sitemap) {
  const chunks = [urlSetStart];
  if (!visitSitemapXml(entries, (row) => chunks.push(row)))
    throw new ContentReadError('invalid-response');
  chunks.push(urlSetEnd);
  return chunks.join('');
}

export function serializeSitemapIndex(entries: readonly string[]) {
  const sitemaps = entries.map((url) => `<sitemap><loc>${xml(url)}</loc></sitemap>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${sitemaps}</sitemapindex>`;
}

export function sitemapResponse(body: string) {
  return new Response(body, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=0, must-revalidate',
    },
  });
}

export function unavailableSitemap() {
  return new Response('Sitemap unavailable', {
    status: 503,
    headers: { 'Cache-Control': 'no-store' },
  });
}

function xml(value: string) {
  const entities: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&apos;',
  };
  return value.replace(/[&<>"']/g, (character) => entities[character] ?? '');
}
