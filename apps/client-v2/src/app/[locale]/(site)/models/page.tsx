import { readCatalog } from '../../../_catalog/read-catalog.server';
import { readPublishedModelsQuery, catalogPreviews } from '../../../../modules/models/server';
import { PublishedModelList } from '../../../../modules/models/published/server';
import { getPageInterface } from '../../../../i18n/server';
import { publishedMessageOrKey } from '../../../../i18n/message-fallback';
import { publicPageMetadata, readCollectionSeo } from '../../../_seo/public-page';
import { serializeModelsCatalogStructuredData } from '../../../_seo/structured-data';
import { readPublicLocale } from '../published-pages';
import { notFound } from 'next/navigation';
import { ContentReadError, readAvailableContent } from '../../../../lib/content/server';
interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}
export async function generateMetadata({ searchParams }: Props) {
  const metadata = await publicPageMetadata('/models');
  return Object.keys(await searchParams).length > 0
    ? { ...metadata, robots: { index: false, follow: true } }
    : metadata;
}
export default async function ModelsPage({ searchParams }: Props) {
  const rawParams = await searchParams;
  const query = readCatalogQuery(rawParams);
  const locale = await readPublicLocale();
  const [{ publication, pricing, previews, dataUpdatedAt }, interfacePublication, seo] =
    await Promise.all([
      readCatalogContent(locale, query),
      getPageInterface(locale),
      readCollectionSeo(locale, '/models'),
    ]);
  const structuredData =
    Object.keys(rawParams).length === 0 && publication && seo?.indexable
      ? serializeModelsCatalogStructuredData({
          origin: seo.origin,
          locale,
          htmlLang: seo.htmlLang,
          title: interfacePublication?.messages
            ? publishedMessageOrKey(interfacePublication.messages, 'catalog.title')
            : 'Models',
          description: interfacePublication?.messages
            ? publishedMessageOrKey(interfacePublication.messages, 'home.featured.description')
            : undefined,
          models: publication.docs,
        })
      : null;
  return (
    <PublishedModelList
      locale={locale}
      dataUpdatedAt={dataUpdatedAt}
      query={query}
      publication={publication}
      facets={publication?.facets ?? null}
      pricing={pricing}
      previews={previews}
      structuredData={structuredData}
    />
  );
}

async function readCatalogContent(locale: string, query: ReturnType<typeof readCatalogQuery>) {
  const result = await readAvailableContent(
    readCatalog(locale, query, { categoryFacetScope: 'without-category' }),
  );
  const publication = result?.publication ?? null;
  const pricing = result?.pricing ?? { status: 'unavailable' as const };
  const previews = catalogPreviews(publication?.docs ?? []);
  const dataUpdatedAt = Date.now();
  return { publication, pricing, previews, dataUpdatedAt };
}

function readCatalogQuery(parameters: Record<string, string | string[] | undefined>) {
  const { search, ...filters } = parameters;
  try {
    return readPublishedModelsQuery(
      typeof search === 'string' && !search.trim() ? filters : parameters,
    );
  } catch (error) {
    if (error instanceof ContentReadError && error.reason === 'rejected') notFound();
    throw error;
  }
}
