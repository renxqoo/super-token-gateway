import { ContentEmpty } from '../../../../components/content/content-empty';
import { getPageInterface } from '../../../../i18n/server';
import { pageMessages } from '../../../../i18n/page-messages';
import { Suspense } from 'react';
import {
  PricingPage,
  PricingDirectory,
  PricingDirectoryLoading,
  findMaxDiscountPercent,
  type PricingDirectoryResource,
} from '../../../../modules/pricing';
import { readPricingDirectory } from '../../../../modules/pricing/server';
import { createPageMetadata, indexableRobots } from '../../../../lib/seo/page-metadata';
import { readCollectionSeo } from '../../../_seo/public-page';
import { serializePricingStructuredData } from '../../../_seo/structured-data';
import { readPublicLocale, readPublishedHome } from '../published-pages';

function readInitialMaxDiscount(directory: PricingDirectoryResource | null): string | null {
  return directory?.status === 'ready' ? findMaxDiscountPercent(directory.entries) : null;
}

export async function generateMetadata({
  searchParams,
}: { searchParams?: Promise<Record<string, string | string[] | undefined>> } = {}) {
  const locale = await readPublicLocale();
  const [seo, query] = await Promise.all([readCollectionSeo(locale, '/pricing'), searchParams]);
  if (!seo) return { robots: { index: false, follow: false } };
  const copy = pageMessages((await getPageInterface(locale)).messages, 'pricingPage');
  if (!copy) return { robots: { index: false, follow: false } };
  const title = `API Pricing: ${copy.title} ${copy.accent}`;
  const metadata = createPageMetadata({
    title,
    description: copy.description,
    ...seo,
    ogKicker: 'MODEL PRICING',
  });
  return {
    ...metadata,
    robots: indexableRobots(seo.indexable && Object.keys(query ?? {}).length === 0),
  };
}

export default async function Page({
  searchParams,
}: { searchParams?: Promise<Record<string, string | string[] | undefined>> } = {}) {
  const locale = await readPublicLocale();
  const query = (await searchParams) ?? {};
  const [home, directory, seo] = await Promise.all([
    readPublishedHome(locale),
    query.pricing === 'full' ? readPricingDirectory(locale) : null,
    readCollectionSeo(locale, '/pricing'),
  ]);
  const copy = pageMessages((await getPageInterface(locale)).messages, 'pricingPage');
  if (!copy) return <ContentEmpty page />;
  const structuredData =
    seo?.indexable && Object.keys(query).length === 0
      ? serializePricingStructuredData({
          origin: seo.origin,
          locale,
          htmlLang: seo.htmlLang,
          title: `API Pricing: ${copy.title} ${copy.accent}`,
          description: copy.description,
          home: home?.home ?? null,
        })
      : null;
  return (
    <>
      {structuredData && (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: structuredData }} />
      )}
      <PricingPage home={home?.home ?? null} initialMaxDiscount={readInitialMaxDiscount(directory)}>
        {directory ? (
          <PricingDirectory resource={directory} />
        ) : (
          <Suspense fallback={<PricingDirectoryLoading />}>
            <Directory locale={locale} />
          </Suspense>
        )}
      </PricingPage>
    </>
  );
}

async function Directory({ locale }: { locale: string }) {
  return <PricingDirectory resource={await readPricingDirectory(locale)} />;
}
