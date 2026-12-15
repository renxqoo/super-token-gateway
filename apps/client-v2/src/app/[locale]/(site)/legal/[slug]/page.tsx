import { cache } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { readPublicLocale } from '../../published-pages';
import { contentPageMetadata } from '../../../../_seo/public-page';
import { serializeLegalStructuredData } from '../../../../_seo/structured-data';
import { readSiteOrigin } from '../../../../../lib/config/site-origin';
import { ContentReadError } from '../../../../../lib/content/server';
import { ContentEmpty } from '../../../../../components/content/content-empty';
import { AgreementPage } from '../../../../../modules/agreements';
import { readAgreement } from '../../../../../modules/agreements/server';

interface AgreementProps {
  params: Promise<{ slug: string }>;
}
const readPage = cache(async (slug: string) => {
  try {
    return await readAgreement(slug);
  } catch (error) {
    if (!(error instanceof ContentReadError)) throw error;
    if (error.reason === 'not-found') notFound();
    return null;
  }
});
export async function generateMetadata({ params }: AgreementProps): Promise<Metadata> {
  const { slug } = await params;
  validateSlug(slug);
  return contentPageMetadata(await readPage(slug), 'en', `/legal/${slug}`);
}
export default async function Page({ params }: AgreementProps) {
  const [{ slug }, locale] = await Promise.all([params, readPublicLocale()]);
  validateSlug(slug);
  const agreement = await readPage(slug);
  if (!agreement) return <ContentEmpty page />;
  const t = await getTranslations({ locale: 'en', namespace: 'cmsModel' });
  const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(
    new Date(`${agreement.lastUpdated}T00:00:00Z`),
  );
  const structuredData = serializeLegalStructuredData({
    origin: readSiteOrigin(),
    slug: agreement.slug,
    title: agreement.title,
    updatedAt: agreement.updatedAt,
    allowIndex: agreement.seo.allowIndex,
  });
  return (
    <AgreementPage
      agreement={agreement}
      locale={locale}
      updatedLabel={t('updated', { date })}
      contentsLabel={t('pageContents')}
      structuredData={structuredData}
    />
  );
}

function validateSlug(slug: string) {
  if (slug.length > 120 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) notFound();
}
