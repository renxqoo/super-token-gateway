import { getPageInterface } from '../../i18n/server';
import { pageMessages } from '../../i18n/page-messages';
import 'server-only';
import type { Metadata } from 'next';
import { cache } from 'react';
import { publishedTranslationPath } from './content-path';
import {
  getLanguagePublication,
  getInterfaceMessages,
  getInterfaceLanguages,
} from '../../i18n/server';
import { readSiteOrigin } from '../../lib/config/site-origin';
import { ContentReadError, readAvailableContent } from '../../lib/content/server';
import { createPageMetadata, indexableRobots } from '../../lib/seo/page-metadata';
import type { PublicPageTranslation, PublicSeo } from '../../modules/site';
import { getPublishedSite } from '../../modules/site/server';
import { readPublicLocale, readPublishedHome } from '../[locale]/(site)/published-pages';
import { publishedMessageOrKey } from '../../i18n/message-fallback';
interface PublishedPage {
  seo: PublicSeo;
  translations: PublicPageTranslation[];
}
export const readCollectionSeo = cache(
  async (locale: string, path: '/models' | '/blog' | '/pricing') => {
    const [publication, site] = await Promise.all([
      readAvailableContent(getInterfaceLanguages(locale)),
      readAvailableContent(getPublishedSite(locale)),
    ]);
    if (!publication) return null;
    const origin = readSiteOrigin();
    return {
      locale,
      path,
      origin,
      htmlLang: publication.locales.find((entry) => entry.code === locale)?.htmlLang ?? locale,
      languages: publication.locales,
      translations: (site?.translations ?? [])
        .filter((entry) => entry.allowIndex)
        .map((entry) => ({ locale: entry.locale, path })),
      indexable: Boolean(origin && site?.seo.allowIndex),
    };
  },
);

export async function publicPageMetadata(path: '/' | '/models' | '/blog'): Promise<Metadata> {
  const locale = await readPublicLocale();
  if (path === '/')
    return contentPageMetadata((await readPublishedHome(locale))?.home ?? null, locale, '/');
  const seo = await readCollectionSeo(locale, path);
  if (!seo) return { robots: { index: false, follow: false } };
  const robots = indexableRobots(seo.indexable);
  if (path === '/blog') {
    const copy = pageMessages((await getPageInterface(locale)).messages, 'blogPage');
    if (!copy) return { robots: { index: false, follow: false } };
    return {
      ...createPageMetadata({
        ...seo,
        title: copy.title,
        description: copy.description,
        ogKicker: copy.title.toUpperCase(),
      }),
      robots,
    };
  }
  const messages = (await readAvailableContent(getInterfaceMessages(locale))) ?? {};
  return {
    ...createPageMetadata({
      ...seo,
      title: publishedMessageOrKey(messages, 'catalog.title'),
      description: publishedMessageOrKey(messages, 'home.featured.description'),
      ogKicker: 'MODEL CATALOG',
    }),
    robots,
  };
}
export async function contentPageMetadata(
  page: PublishedPage | null,
  locale: string,
  path: string,
): Promise<Metadata> {
  if (!page) return { robots: { index: false, follow: false } };
  if (page.seo.canonicalPath !== `/${locale}${path === '/' ? '' : path}`)
    throw new ContentReadError('invalid-response');
  const publication = await readAvailableContent(getLanguagePublication(undefined, locale));
  if (!publication) return { robots: { index: false, follow: false } };
  const enabled = publication.locales.map((language) => language.code);
  const origin = readSiteOrigin();
  const translations = page.translations
    .filter((entry) => entry.allowIndex && enabled.includes(entry.locale))
    .map((entry) => ({
      locale: entry.locale,
      path: publishedTranslationPath(entry, path === '/'),
    }));
  return {
    ...createPageMetadata({
      title: page.seo.title,
      description: page.seo.description || undefined,
      image: page.seo.image,
      locale,
      path,
      translations,
      languages: publication.locales,
      origin,
      brandSuffix: false,
    }),
    title: { absolute: page.seo.title },
    robots: indexableRobots(Boolean(origin) && page.seo.allowIndex),
  };
}
export async function privateAuthMetadata(mode: 'login' | 'register') {
  const locale = await readPublicLocale();
  const messages = (await readAvailableContent(getInterfaceMessages(locale))) ?? {};
  return { title: publishedMessageOrKey(messages, `auth.${mode}.title`) };
}
