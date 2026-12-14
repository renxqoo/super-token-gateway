import type { Metadata } from 'next';
import { pageMessages } from '../../../../i18n/page-messages';
import { cache } from 'react';
import { notFound } from 'next/navigation';
import { createPageMetadata, indexableRobots } from '../../../../lib/seo/page-metadata';
import { ContentReadError } from '../../../../lib/content/server';
import { readSiteOrigin } from '../../../../lib/config/site-origin';
import { getPageInterface } from '../../../../i18n/server';
import { getPublishedAbout, getPublishedSite } from '../../../../modules/site/server';
import { ContentEmpty } from '../../../../components/content/content-empty';
import { ContentRichText } from '../../../../components/content';
import { serializeAboutStructuredData } from '../../../_seo/structured-data';
import { readPublicLocale } from '../published-pages';
import { AboutHero, AboutClosingCta } from './about-sections';

const readAbout = cache(async () => {
  const locale = await readPublicLocale();
  try {
    const [site, about] = await Promise.all([getPublishedSite(locale), getPublishedAbout(locale)]);
    if (!site || !about) notFound();
    return { locale, site, ...about, indexable: site.seo.allowIndex && about.seo.allowIndex };
  } catch (error) {
    if (!(error instanceof ContentReadError)) throw error;
    if (error.reason === 'not-found') notFound();
    return null;
  }
});

export async function generateMetadata(): Promise<Metadata> {
  const page = await readAbout();
  if (!page) return { robots: { index: false, follow: true } };
  const { locale, site, seo, translations, indexable } = page;
  const { languages } = await getPageInterface(locale);
  const origin = readSiteOrigin();
  const published = new Set(site.translations.filter((t) => t.allowIndex).map((t) => t.locale));
  return {
    ...createPageMetadata({
      title: seo.title,
      description: seo.description,
      locale,
      path: '/about',
      translations: translations
        .filter((t) => t.allowIndex && published.has(t.locale))
        .map((t) => ({ locale: t.locale, path: '/about' })),
      languages: languages.locales,
      origin,
      ogKicker: 'ABOUT',
      brandSuffix: false,
    }),
    title: { absolute: seo.title },
    robots: indexableRobots(Boolean(origin) && indexable),
  };
}

export default async function AboutPage() {
  const page = await readAbout();
  if (!page) return <ContentEmpty page />;
  const { locale, site, seo, body, indexable } = page;
  const { languages, messages } = await getPageInterface(locale);
  const htmlLang = languages.locales.find((entry) => entry.code === locale)?.htmlLang ?? locale;
  const copy = pageMessages(messages, 'aboutPage');
  const structuredData = indexable
    ? serializeAboutStructuredData({
        origin: readSiteOrigin(),
        locale,
        htmlLang,
        title: seo.title,
        description: seo.description,
        site,
      })
    : null;
  return (
    <main id="main" className="bg-surface text-on-surface">
      {structuredData && (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: structuredData }} />
      )}
      <AboutHero title={seo.title} description={seo.description} />
      <article
        aria-label={seo.title}
        className="relative mx-auto -mt-12 mb-16 w-[calc(100%-2rem)] max-w-4xl rounded-3xl bg-surface-lowest px-6 py-8 shadow-[0_12px_48px_rgba(15,23,42,0.07)] sm:-mt-16 sm:mb-24 sm:p-12 lg:px-20 lg:py-16 dark:bg-card"
      >
        <ContentRichText content={body} variant="editorial" />
      </article>
      {copy && <AboutClosingCta copy={copy} />}
    </main>
  );
}
