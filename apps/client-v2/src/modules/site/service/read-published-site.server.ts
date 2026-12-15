import 'server-only';
import { cache } from 'react';
import { isContentId } from '../../../lib/content/content-id';
import { parseContentRecord, materializeContentMedia } from '../../../lib/content/server';
import { getInterfacePublication } from '../../../i18n/server';
import type { PublicSite } from '../site-contract';
import {
  contentRecord as record,
  contentChoice as choice,
  contentText as text,
  contentNullableText as nullableText,
  contentId as id,
  contentLocale as localeCode,
  contentUrl as url,
  contentList as list,
  contentStrings,
  invalidContent as invalid,
  uniqueContent,
} from './content-values.server';
import {
  parsePublicLink,
  parseNullableAsset,
  parsePublicSeo,
  parsePageTranslations,
} from './parse-public-content.server';

export function parsePublishedSite(value: unknown, locale: string): PublicSite {
  const source = record(value);
  const brand = record(source.brand);
  const header = record(source.header);
  const footer = record(source.footer);
  if (source.version !== 'site-content.v1' || source.locale !== locale) invalid();
  const editorial = publicationStamp(source);
  const seo = parsePublicSeo(source.seo, `/${locale}`);
  return {
    ...editorial,
    version: 'site-content.v1',
    locale,
    brand: {
      name: text(brand.name),
      tagline: text(brand.tagline),
      logo: parseNullableAsset(brand.logo),
    },
    title: text(source.title),
    description: text(source.description),
    apiBaseUrl: source.apiBaseUrl === null ? null : url(source.apiBaseUrl),
    header: parseHeader(header),
    footer: {
      socialLinks: uniqueContent(list(footer.socialLinks, parseSocialLink, 20), (item) => item.id),
      groups: uniqueContent(list(footer.groups, parseGroup), (item) => item.id),
      copyright: text(footer.copyright),
      disclaimer: nullableText(footer.disclaimer),
    },
    ui: parseSiteUi(source.ui),
    seo,
    translations: parsePageTranslations(source.translations, {
      locale,
      canonicalPath: seo.canonicalPath,
      allowIndex: seo.allowIndex,
      contentUpdatedAt: editorial.contentUpdatedAt,
    }),
  };
}
const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const parsedSites = new WeakMap<object, PublicSite>();

function parseSocialLink(value: unknown) {
  const item = record(value);
  if (
    !isContentId(item.id) ||
    Object.keys(item).some((key) => !['id', 'label', 'url', 'icon'].includes(key))
  )
    invalid();
  const label = text(item.label);
  if (Array.from(graphemeSegmenter.segment(label)).length > 256) invalid();
  const target = url(item.url);
  if (!/^https:\/\//i.test(target)) invalid();
  return { id: item.id, label, url: target, icon: parseNullableAsset(item.icon) };
}

function parseGroup(value: unknown) {
  const item = record(value);
  return { id: id(item.id), title: text(item.title), links: list(item.links, parsePublicLink) };
}
export const getPublishedSite = cache(async (locale: string) => {
  localeCode(locale);
  const publication = await getInterfacePublication(locale);
  if (publication.site === null) return null;
  const cached = parsedSites.get(publication.site);
  if (cached?.locale === locale) return cached;
  const site = parseContentRecord(publication.site);
  const parsed = parsePublishedSite(
    {
      ...record(materializeContentMedia(site.data, site.media)),
      seo: site.seo,
      translations: site.translations,
      version: 'site-content.v1',
      locale,
      revision: site.versionId,
      contentUpdatedAt: site.updatedAt,
    },
    locale,
  );
  parsedSites.set(publication.site, parsed);
  return parsed;
});

function parseSiteUi(value: unknown) {
  return contentStrings(value, [
    'homeLabel',
    'skip',
    'language',
    'openNavigation',
    'closeNavigation',
    'mainNavigationLabel',
    'mobileNavigationLabel',
    'account',
    'register',
    'statusPreview',
    'backToTop',
  ]);
}

function publicationStamp(source: Record<string, unknown>) {
  return {
    revision: text(source.revision),
    contentUpdatedAt: source.contentUpdatedAt === null ? null : text(source.contentUpdatedAt, 64),
  };
}

function parseHeader(header: Record<string, unknown>): PublicSite['header'] {
  const docsUrl = header.docsUrl ? url(header.docsUrl) : undefined;
  if (docsUrl && !docsUrl.startsWith('https://')) invalid();
  const quickMenu = header.quickMenu == null ? undefined : record(header.quickMenu);
  return {
    consoleLink: parsePublicLink(header.consoleLink),
    ...(docsUrl && { docsUrl }),
    ...(quickMenu && {
      quickMenu: {
        shortcuts: uniqueContent(
          list(
            quickMenu.shortcuts,
            (raw) => {
              const item = record(raw);
              return {
                id: id(item.id),
                icon: choice(item.icon, ['sparkles', 'terminal', 'tags'] as const),
                link: parsePublicLink(item.link),
                ...(item.description && typeof item.description === 'string'
                  ? { description: text(item.description) }
                  : {}),
              };
            },
            6,
          ),
          (item) => item.id,
        ),
      },
    }),
  };
}
