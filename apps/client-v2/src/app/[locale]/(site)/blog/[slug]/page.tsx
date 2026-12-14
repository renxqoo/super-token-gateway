import { getPageInterface } from '../../../../../i18n/server';
import { pageMessages } from '../../../../../i18n/page-messages';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ContentEmpty } from '../../../../../components/content/content-empty';
import { getLanguagePublication } from '../../../../../i18n/server';
import { readSiteOrigin } from '../../../../../lib/config/site-origin';
import { readBlogPathSlug } from '../../../../../lib/content/article-slug';
import { ContentReadError, readAvailableContent } from '../../../../../lib/content/server';
import { BlogDetailPage } from '../../../../../modules/blog';
import {
  publishedBlogPostMetadata,
  readBlogPage,
  renderArticleContent,
  serializePublishedBlogStructuredData,
} from '../../../../../modules/blog/server';
import { readPublicLocale } from '../../published-pages';

interface BlogPostPageProps {
  params: Promise<{ slug: string }>;
}

export async function generateMetadata({ params }: BlogPostPageProps): Promise<Metadata> {
  const { slug } = await params;
  const locale = await readPublicLocale();
  const [publication, languages] = await Promise.all([
    readPost(locale, slug),
    readAvailableContent(getLanguagePublication(undefined, locale)),
  ]);
  return publication && languages
    ? publishedBlogPostMetadata(publication.post, locale, {
        origin: readSiteOrigin(),
        preview: publication.preview,
        languages: languages.locales,
      })
    : { robots: { index: false, follow: false } };
}

export default async function BlogPostPage({ params }: BlogPostPageProps) {
  const { slug } = await params;
  const locale = await readPublicLocale();
  const publication = await readPost(locale, slug);
  if (!publication) return <ContentEmpty page />;
  const languages = await readAvailableContent(getLanguagePublication(undefined, locale));
  const formattingLocale =
    languages?.locales.find((entry) => entry.code === locale)?.htmlLang ?? locale;
  const copy = pageMessages((await getPageInterface(locale)).messages, 'blogPage');
  if (!copy) return <ContentEmpty page />;
  const structuredData = serializePublishedBlogStructuredData(publication.post, locale, {
    origin: readSiteOrigin(),
    htmlLang: formattingLocale,
    blogLabel: copy.title,
    homeLabel: copy.home,
    preview: publication.preview,
  });
  const { articleBlocks, sidebarCard } = renderArticleContent(publication.post.body, {
    locale,
    formattingLocale,
    copy,
    preview: publication.preview,
  });
  return (
    <BlogDetailPage
      post={publication.post}
      related={publication.related}
      locale={locale}
      preview={publication.preview}
      structuredData={structuredData}
      articleBlocks={articleBlocks}
      sidebarCard={sidebarCard}
    />
  );
}

async function readPost(locale: string, routeSlug: string) {
  const slug = readBlogPathSlug(routeSlug);
  if (!slug) notFound();
  try {
    return await readBlogPage(locale, slug);
  } catch (error) {
    if (!(error instanceof ContentReadError)) throw error;
    if (error.reason === 'not-found') notFound();
    return null;
  }
}
