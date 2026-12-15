import { ContentEmpty } from '../../../../components/content/content-empty';
import { getPageInterface } from '../../../../i18n/server';
import { pageMessages } from '../../../../i18n/page-messages';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ContentReadError, readAvailableContent } from '../../../../lib/content/server';
import { BlogListPage } from '../../../../modules/blog';
import { getPublishedBlogCatalog, readPublishedBlogQuery } from '../../../../modules/blog/server';
import { publicPageMetadata, readCollectionSeo } from '../../../_seo/public-page';
import { serializeBlogIndexStructuredData } from '../../../_seo/structured-data';
import { readPublicLocale } from '../published-pages';

interface BlogPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export async function generateMetadata({ searchParams }: BlogPageProps): Promise<Metadata> {
  const metadata = await publicPageMetadata('/blog');
  return Object.keys(await searchParams).length > 0
    ? { ...metadata, robots: { index: false, follow: true } }
    : metadata;
}

export default async function BlogPage({ searchParams }: BlogPageProps) {
  const rawParams = await searchParams;
  const query = readQuery(rawParams);
  const locale = await readPublicLocale();
  const [catalog, seo] = await Promise.all([
    readAvailableContent(getPublishedBlogCatalog(locale, query)),
    readCollectionSeo(locale, '/blog'),
  ]);
  const htmlLang = seo?.htmlLang ?? locale;
  const copy = pageMessages((await getPageInterface(locale)).messages, 'blogPage');
  if (!copy) return <ContentEmpty page />;
  const structuredData =
    Object.keys(rawParams).length === 0 && catalog && seo?.indexable
      ? serializeBlogIndexStructuredData({
          origin: seo.origin,
          locale,
          htmlLang,
          title: copy.title,
          description: copy.description,
          homeLabel: copy.home,
          posts: catalog.posts,
        })
      : null;
  return (
    <>
      {structuredData && (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: structuredData }} />
      )}
      <BlogListPage locale={locale} query={query} catalog={catalog} />
    </>
  );
}

function readQuery(parameters: Record<string, string | string[] | undefined>) {
  try {
    return readPublishedBlogQuery(parameters);
  } catch (error) {
    if (error instanceof ContentReadError && error.reason === 'rejected') notFound();
    throw error;
  }
}
