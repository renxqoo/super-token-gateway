import type { Metadata } from 'next';
import { DEFAULT_LOCALE } from '../../i18n/locale-registry';
import { localizedPath } from '../localized-path';

export interface PublishedTranslation {
  locale: string;
  path: string;
}
export interface SeoLanguage {
  code: string;
  htmlLang: string;
}

const openGraphLocaleMap: Record<string, string> = {
  en: 'en_US',
  zh: 'zh_CN',
  'zh-cn': 'zh_CN',
  'zh-tw': 'zh_TW',
  'zh-hant': 'zh_TW',
  ja: 'ja_JP',
  ko: 'ko_KR',
  de: 'de_DE',
  fr: 'fr_FR',
  es: 'es_ES',
  pt: 'pt_BR',
  ru: 'ru_RU',
  ar: 'ar_AR',
  id: 'id_ID',
};

export function openGraphLocale(tag: string) {
  const normalized = tag.trim().toLowerCase();
  const mapped = openGraphLocaleMap[normalized];
  if (mapped) return mapped;
  const parts = tag.trim().split('-');
  if (parts.length >= 2 && /^[a-z]{2,3}$/i.test(parts[0]) && /^[a-z]{2}$/i.test(parts[1]))
    return `${parts[0].toLowerCase()}_${parts[1].toUpperCase()}`;
  return parts[0].toLowerCase();
}

export function indexableRobots(index: boolean): NonNullable<Metadata['robots']> {
  return index
    ? {
        index: true,
        follow: true,
        googleBot: {
          index: true,
          follow: true,
          'max-image-preview': 'large',
          'max-snippet': -1,
          'max-video-preview': -1,
        },
      }
    : { index: false, follow: true };
}

export function defaultOgImageUrl(
  origin: string,
  { title, description, kicker }: { title: string; description?: string; kicker?: string },
) {
  const url = new URL('/api/og', origin);
  url.searchParams.set('title', title.slice(0, 120));
  if (description) url.searchParams.set('description', description.slice(0, 200));
  if (kicker) url.searchParams.set('kicker', kicker.slice(0, 48));
  return url.href;
}

function brandedSocialTitle(title: string, brandSuffix: boolean) {
  if (!brandSuffix || /\bOneAster\b/i.test(title)) return title;
  return `${title} — OneAster`;
}

export interface CreatePageMetadataInput {
  title: string;
  description?: string;
  locale: string;
  path: string;
  translations: readonly PublishedTranslation[];
  languages: readonly SeoLanguage[];
  origin: string | null;
  image?: { url: string; width: number | null; height: number | null; alt: string } | null;
  brandSuffix?: boolean;
  ogKicker?: string;
}

function alternateOpenGraphLocales({
  locale,
  ogLocale,
  translations,
  languages,
}: {
  locale: string;
  ogLocale: string;
  translations: readonly PublishedTranslation[];
  languages: readonly SeoLanguage[];
}) {
  return [
    ...new Set(
      translations
        .filter((entry) => entry.locale !== locale)
        .flatMap((entry) => {
          const match = languages.find((candidate) => candidate.code === entry.locale);
          return match ? [openGraphLocale(match.htmlLang)] : [];
        })
        .filter((tag) => tag !== ogLocale),
    ),
  ];
}

export function createPageMetadata({
  title,
  description,
  locale,
  path,
  translations,
  languages,
  origin,
  image,
  brandSuffix = true,
  ogKicker,
}: CreatePageMetadataInput): Metadata {
  if (!origin) return { title, description, robots: { index: false, follow: true } };
  const canonical = publicUrl(origin, locale, path);
  const socialTitle = brandedSocialTitle(title, brandSuffix);
  const resolvedImage = image ?? {
    url: defaultOgImageUrl(origin, { title, description, kicker: ogKicker }),
    width: 1200,
    height: 630,
    alt: socialTitle,
  };
  const currentLang = languages.find((entry) => entry.code === locale)?.htmlLang ?? locale;
  const ogLocale = openGraphLocale(currentLang);
  return {
    title,
    description,
    alternates: { canonical, languages: languageAlternates(origin, translations, languages) },
    openGraph: openGraphMetadata({
      title: socialTitle,
      description,
      canonical,
      image: resolvedImage,
      ogLocale,
      alternateLocale: alternateOpenGraphLocales({ locale, ogLocale, translations, languages }),
    }),
    twitter: {
      card: 'summary_large_image',
      title: socialTitle,
      description,
      images: [{ url: resolvedImage.url, alt: resolvedImage.alt }],
    },
  };
}

export function publicUrl(origin: string, locale: string, path: string) {
  if (
    !isPublicLocale(locale) ||
    !path.startsWith('/') ||
    path.startsWith('//') ||
    /[\\?#]/.test(path) ||
    path.split('/').some((part) => part === '.' || part === '..')
  )
    throw new Error('Invalid public path');
  const pathname = localizedPath(locale, path);
  const url = new URL(pathname, origin);
  if (url.pathname !== pathname || url.origin !== new URL(origin).origin)
    throw new Error('Invalid public URL');
  return url.href;
}

function isPublicLocale(locale: string) {
  if (locale.length > 64 || !/^[a-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(locale)) return false;
  try {
    return Intl.getCanonicalLocales(locale)[0] === locale;
  } catch {
    return false;
  }
}

export function languageAlternates(
  origin: string,
  translations: readonly PublishedTranslation[],
  languages: readonly SeoLanguage[],
) {
  const alternates: Record<string, string> = {};
  for (const entry of translations) {
    const language = languages.find((candidate) => candidate.code === entry.locale);
    if (!language) continue;
    const url = publicUrl(origin, entry.locale, entry.path);
    alternates[language.htmlLang] = url;
    if (entry.locale === DEFAULT_LOCALE) alternates['x-default'] = url;
  }
  return alternates;
}

function openGraphMetadata({
  title,
  description,
  canonical,
  image,
  ogLocale,
  alternateLocale,
}: {
  title: string;
  description?: string;
  canonical: string;
  image: { url: string; width: number | null; height: number | null; alt: string };
  ogLocale: string;
  alternateLocale: string[];
}): Metadata['openGraph'] {
  return {
    type: 'website',
    siteName: 'OneAster',
    locale: ogLocale,
    ...(alternateLocale.length > 0 ? { alternateLocale } : {}),
    title,
    description,
    url: canonical,
    images: [
      {
        url: image.url,
        alt: image.alt,
        ...(image.width ? { width: image.width } : {}),
        ...(image.height ? { height: image.height } : {}),
      },
    ],
  };
}
