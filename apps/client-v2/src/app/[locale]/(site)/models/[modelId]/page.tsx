import type { Metadata } from 'next';
import { Suspense } from 'react';
import { headers } from 'next/headers';
import { ContentReadError, readAvailableContent } from '../../../../../lib/content/server';
import { readSiteOrigin } from '../../../../../lib/config/site-origin';
import { notFound } from 'next/navigation';
import {
  readModelCatalog,
  readModelIntegrations,
  publishedModelMetadata,
  readModelPage,
  serializePublishedModelStructuredData,
} from '../../../../../modules/models/server';
import {
  PublishedModelDetail,
  PublishedModelPending,
} from '../../../../../modules/models/published/server';
import { getLanguagePublication } from '../../../../../i18n/server';
import { readPublicLocale } from '../../published-pages';
import { ContentEmpty } from '../../../../../components/content/content-empty';
import { renderModelTrial } from './model-trial';

interface ModelPageProps {
  params: Promise<{ modelId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export async function generateMetadata({ params }: ModelPageProps): Promise<Metadata> {
  const { modelId } = await params;
  const locale = await readPublicLocale();
  const [publication, languages] = await Promise.all([
    readPage(locale, modelId),
    readAvailableContent(getLanguagePublication(undefined, locale)),
  ]);
  return publication && languages
    ? publishedModelMetadata(publication.model, locale, {
        origin: readSiteOrigin(),
        preview: publication.preview,
        languages: languages.locales,
      })
    : { robots: { index: false, follow: false } };
}

export default async function ModelPage({ params, searchParams }: ModelPageProps) {
  const { modelId } = await params;
  const locale = await readPublicLocale();
  const publication = await readPage(locale, modelId);
  if (!publication) return <ContentEmpty page />;
  const { model, related, preview } = publication;
  const catalog = readModelCatalog(model.modelId, undefined, locale);
  if (!preview && model.requestExamples.length > 0)
    void readAvailableContent(readModelIntegrations(model.slug, locale, { selection: {} }));
  const [query, languages, requestHeaders] = await Promise.all([
    searchParams,
    readAvailableContent(getLanguagePublication(undefined, locale)),
    headers(),
  ]);
  const formattingLocale =
    languages?.locales.find((entry) => entry.code === locale)?.htmlLang ?? locale;
  const detail = {
    model,
    locale,
    formattingLocale,
    catalog,
    related,
    variants: publication.variants,
    comparisons: publication.comparisons,
    comparisonDimensions: publication.comparisonDimensions,
    structuredData: serializePublishedModelStructuredData(model, locale, {
      origin: readSiteOrigin(),
      htmlLang: formattingLocale,
      preview,
    }),
    catalogHref: typeof query.catalog === 'string' ? query.catalog : undefined,
    preview,
  };
  if (!preview && requestHeaders.get('x-oneaster-request-kind') === 'navigation')
    return (
      <Suspense fallback={<PublishedModelPending {...detail} />}>
        <ModelContent {...detail} />
      </Suspense>
    );
  return renderModelContent(detail);
}

const ModelContent = renderModelContent;

async function renderModelContent({
  catalog,
  ...detail
}: Omit<Parameters<typeof PublishedModelDetail>[0], 'catalog' | 'children'> & {
  catalog: ReturnType<typeof readModelCatalog>;
}) {
  const resource = await catalog;
  return (
    <PublishedModelDetail {...detail} catalog={resource}>
      {detail.preview ? null : renderModelTrial(detail.model, resource, detail.locale)}
    </PublishedModelDetail>
  );
}

async function readPage(locale: string, slug: string) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 120) notFound();
  try {
    return await readModelPage(locale, slug);
  } catch (error) {
    if (!(error instanceof ContentReadError)) throw error;
    if (error.reason === 'not-found') notFound();
    return null;
  }
}
