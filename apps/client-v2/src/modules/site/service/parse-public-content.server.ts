import 'server-only';
import { parseContentMedia } from '../../../lib/content/server';
import { readContentOrigin, ContentReadError } from '../../../lib/content/server';
import type { PublicAsset, PublicLink, PublicPageTranslation, PublicSeo } from '../site-contract';
import {
  contentRecord as record,
  contentText as text,
  contentVerbatim as verbatim,
  contentFlag as flag,
  contentInteger as integer,
  contentList as list,
  contentChoice as choice,
  contentId as id,
  contentLocale as localeCode,
  contentTime as time,
  contentUrl as url,
  invalidContent as invalid,
  uniqueContent,
  validateInternalPath,
} from './content-values.server';

export function parsePublicLink(value: unknown): PublicLink {
  const source = record(value);
  const kind = choice(source.kind, ['internal', 'external', 'action']);
  const label = text(source.label);
  if (kind === 'external') {
    const target = url(source.url);
    if (target.startsWith('/')) invalid();
    return { kind, label, url: target };
  }
  if (kind === 'action')
    return {
      kind,
      label,
      action: choice(source.action, ['console']),
      ...(source.section == null
        ? {}
        : { section: choice(source.section, ['overview', 'keys', 'usage']) }),
    };
  const path = url(source.path);
  validateInternalPath(path);
  return {
    kind,
    label,
    path,
    ...(source.anchor == null ? {} : { anchor: id(source.anchor) }),
  };
}
export function parsePublicAsset(value: unknown): PublicAsset {
  const source = record(value);
  const decorative = flag(source.decorative);
  const alt = verbatim(source.alt);
  if (decorative ? alt !== '' : !alt.trim()) invalid();
  let target = url(source.url);
  if (target.startsWith('/') && !target.startsWith('/api/content-preview/media/')) {
    const origin = readContentOrigin();
    if (!origin) throw new ContentReadError('configuration');
    target = new URL(target, origin).href;
  }
  return {
    url: target,
    alt,
    decorative,
    width: source.width === null ? null : integer(source.width, 1),
    height: source.height === null ? null : integer(source.height, 1),
    mimeType: choice(source.mimeType, [
      'image/png',
      'image/jpeg',
      'image/webp',
      'image/avif',
      'image/gif',
    ]),
  };
}
export function parseNullableAsset(value: unknown) {
  return value === null ? null : parsePublicAsset(value);
}
export function parsePublicSeo(
  value: unknown,
  canonical: string,
  { allowEmptyDescription = false }: { allowEmptyDescription?: boolean } = {},
): PublicSeo {
  const source = record(value);
  if (source.canonicalPath !== canonical) invalid();
  return {
    title: text(source.title),
    description: allowEmptyDescription && source.description === '' ? '' : text(source.description),
    canonicalPath: canonical,
    ...(source.image ? { image: parseSeoImage(source.image) } : {}),
    allowIndex: flag(source.allowIndex),
  };
}
export function parsePublicTranslation(value: unknown): PublicPageTranslation {
  const source = record(value);
  const locale = localeCode(source.locale);
  const canonicalPath = url(source.canonicalPath);
  if (!canonicalPath.startsWith(`/${locale}/`) && canonicalPath !== `/${locale}`) invalid();
  return {
    locale,
    canonicalPath,
    allowIndex: flag(source.allowIndex),
    contentUpdatedAt: time(source.updatedAt),
  };
}
export function parsePageTranslations(value: unknown, self: PublicPageTranslation) {
  const translations = uniqueContent(list(value, parsePublicTranslation), (entry) => entry.locale);
  const own = translations.find((entry) => entry.locale === self.locale);
  if (
    !own ||
    own.canonicalPath !== self.canonicalPath ||
    own.allowIndex !== self.allowIndex ||
    own.contentUpdatedAt !== self.contentUpdatedAt
  )
    invalid();
  return translations;
}

function parseSeoImage(value: unknown) {
  const media = parseContentMedia(value);
  return parsePublicAsset({ ...media, decorative: media.alt === '' });
}
