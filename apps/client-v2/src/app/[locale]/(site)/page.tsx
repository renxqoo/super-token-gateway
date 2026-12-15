import { cookies } from 'next/headers';
import { PREVIEW_COOKIE } from '../../../modules/model-content';
import { PreviewNotice } from '../../../modules/cms-model-page';
import { Suspense } from 'react';
import { getLanguagePublication, RouteMessages } from '../../../i18n/server';
import { publicPageMetadata } from '../../_seo/public-page';
import {
  HomePage,
  HomeCatalog,
  HomeProviderStage,
  HomePricingSection,
  HomeNews,
  HomeApi,
  HomeApiLoading,
  type HomeCatalogSection,
  type HomeNewsArticle,
  type PublicHome,
} from '../../../modules/home';
import {
  type PublishedHomeContent,
  readHomeCatalog,
  homeCatalogCards,
  readHomePreview,
  readHomeApi,
} from '../../../modules/home/server';
import { publishedBlogPostHref } from '../../../modules/blog/server';
import { type PublishedModelCard } from '../../../modules/models/home';

import { readPublicLocale, readPublishedHome } from './published-pages';
import { isUuid } from '../../../lib/validation';
import { redirect } from '../../../lib/navigation';
import { readAvailableContent } from '../../../lib/content/server';
import { getPublishedSite } from '../../../modules/site/server';
import { readSiteOrigin } from '../../../lib/config/site-origin';
import { serializeHomeStructuredData } from '../../_seo/structured-data';

export async function generateMetadata() {
  return publicPageMetadata('/');
}

export default async function Homepage({
  searchParams,
}: { searchParams?: Promise<Record<string, string | string[] | undefined>> } = {}) {
  const locale = await readPublicLocale();
  return (
    <RouteMessages scope="home" params={Promise.resolve({ locale })}>
      {await readHomepage(locale, searchParams)}
    </RouteMessages>
  );
}

async function readHomepage(
  locale: string,
  searchParams?: Promise<Record<string, string | string[] | undefined>>,
) {
  const query = await searchParams;
  const orderId = query?.order_id;
  if (isUuid(orderId)) redirect({ href: `/console/recharges/${orderId}?returned=1`, locale });
  if (query?.pricing === 'full') redirect({ href: '/pricing?pricing=full#model-rates', locale });
  const preview = query?.preview === 'home';
  if (preview) {
    const grant = (await cookies()).get(PREVIEW_COOKIE)?.value;
    const draft = grant ? await readAvailableContent(readHomePreview(locale, grant)) : null;
    if (!draft) return <HomePage home={null} emptyVariant="unavailable" />;
    return (
      <>
        <div className="relative z-10 bg-surface pt-24">
          <PreviewNotice />
        </div>
        {await renderHome(locale, draft.page, true)}
      </>
    );
  }
  return renderHome(locale, await readPublishedHome(locale), false);
}
async function renderHome(locale: string, content: PublishedHomeContent | null, preview: boolean) {
  if (!content?.home)
    return <HomePage home={null} emptyVariant={content ? 'empty' : 'unavailable'} />;
  const { home, cards, providers, modelTotal } = content;
  const { starter, selected } = homeModels(home, cards);
  const catalog = readHomeCatalog(locale, selected);
  const site = await readAvailableContent(getPublishedSite(locale));
  return (
    <HomePage
      apiBaseUrl={site?.apiBaseUrl}
      home={home}
      structuredData={preview ? null : await readHomeStructuredData(home, starter, locale)}
      modelTotal={Promise.resolve(modelTotal)}
      providers={
        home.providers && (
          <Suspense fallback={null}>
            <ProviderStageSection
              catalog={catalog}
              providers={home.providers}
              companies={providers}
            />
          </Suspense>
        )
      }
      api={
        home.apiExamples.items.length > 0 && (
          <Suspense fallback={<HomeApiLoading />}>
            <ApiSection locale={locale} home={home} models={cards} />
          </Suspense>
        )
      }
      pricing={
        <Suspense fallback={null}>
          <PricingSection catalog={catalog} pricing={home.pricing} />
        </Suspense>
      }
      news={<NewsSection locale={locale} news={home.news} />}
    >
      <Suspense
        fallback={
          <HomeCatalog
            section={homeCatalogCards(locale, starter)}
            discovery={home.discovery}
            apiBaseUrl={site?.apiBaseUrl}
            pricePending
          />
        }
      >
        <CatalogSection
          apiBaseUrl={site?.apiBaseUrl}
          catalog={catalog}
          discovery={home.discovery}
        />
      </Suspense>
    </HomePage>
  );
}
async function CatalogSection({
  apiBaseUrl,
  catalog,
  discovery,
}: {
  catalog: Promise<HomeCatalogSection>;
  discovery: PublicHome['discovery'];
  apiBaseUrl?: string | null;
}) {
  return <HomeCatalog apiBaseUrl={apiBaseUrl} section={await catalog} discovery={discovery} />;
}
async function ProviderStageSection({
  catalog,
  providers,
  companies,
}: {
  catalog: Promise<HomeCatalogSection>;
  providers: NonNullable<PublicHome['providers']>;
  companies: PublishedHomeContent['providers'];
}) {
  const byId = new Map((await catalog).models.map((item) => [item.id, item]));
  const groups = providers.groups.flatMap((group) => {
    const company = companies.find((item) => item.id === group.developer);
    const models = group.models.flatMap((id) => byId.get(id) ?? []);
    return company && models.length > 0
      ? [
          {
            primaryLink: group.primaryLink,
            secondaryLink: group.secondaryLink,
            id: company.id,
            provider: company.title,
            summary: company.summary,
            models,
          },
        ]
      : [];
  });
  return <HomeProviderStage groups={groups} providers={providers} />;
}
async function PricingSection({
  catalog,
  pricing,
}: {
  catalog: Promise<HomeCatalogSection>;
  pricing: PublicHome['pricing'];
}) {
  return <HomePricingSection section={await catalog} pricing={pricing} />;
}
function NewsSection({ locale, news }: { locale: string; news: PublicHome['news'] }) {
  const posts: HomeNewsArticle[] = news.articles.map((post) => ({
    id: post.id,
    slug: post.slug,
    title: post.title,
    summary: post.summary ?? '',
    tag: post.tags?.[0]?.title ?? null,
    publishedAt: post.publishedAt ?? '',
    coverUrl: post.cover?.url ?? null,
    coverAlt: post.cover?.alt && post.cover.alt.length > 0 ? post.cover.alt : post.title,
    href: publishedBlogPostHref(post.slug),
  }));
  return <HomeNews posts={posts} locale={locale} news={news} />;
}

async function ApiSection({
  locale,
  models,
  home,
}: {
  locale: string;
  models: PublishedModelCard[];
  home: PublicHome;
}) {
  return (
    <HomeApi
      {...await readHomeApi(locale, home, models)}
      home={{ apiExamples: home.apiExamples }}
    />
  );
}
async function readHomeStructuredData(
  home: PublicHome,
  starterModels: readonly PublishedModelCard[],
  locale: string,
) {
  const origin = readSiteOrigin();
  if (!origin || !home.seo.allowIndex) return null;
  const [site, publication] = await Promise.all([
    readAvailableContent(getPublishedSite(locale)),
    readAvailableContent(getLanguagePublication(undefined, locale)),
  ]);
  const htmlLang =
    publication?.locales.find((language) => language.code === locale)?.htmlLang ?? locale;
  return serializeHomeStructuredData({
    home,
    starterModels,
    site,
    locale,
    htmlLang,
    origin,
  });
}

function homeModels(home: PublicHome, cards: PublishedModelCard[]) {
  const selected = new Set(
    home.discovery.hidden ? [] : home.discovery.groups.flatMap((group) => group.models),
  );
  const starter = cards.filter((card) => selected.has(card.id));
  if (!home.pricing.hidden) for (const id of home.pricing.models) selected.add(id);
  if (!home.providers?.hidden)
    for (const group of home.providers?.groups ?? [])
      for (const id of group.models) selected.add(id);
  return { starter, selected: cards.filter((card) => selected.has(card.id)) };
}
