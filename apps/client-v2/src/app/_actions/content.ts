'use server';
import { unstable_rethrow } from 'next/navigation';
import { headers } from 'next/headers';
import { getInterfaceLanguages } from '../../i18n/server';
import { ContentReadError } from '../../lib/content/server';
import type { LanguageTargetResult } from '../../lib/i18n/locale-context';
import { getPublishedModel } from '../../modules/models/server';
import { getPublishedBlogPost, publishedBlogPostHref } from '../../modules/blog/server';
import { readBlogPathSlug } from '../../lib/content/article-slug';
import { requestLanguage } from '../../lib/request-language.server';
export async function resolveContentLanguageAction(
  locale: string,
  href: string,
): Promise<LanguageTargetResult> {
  if (typeof locale !== 'string' || !safeTarget(href)) return { ok: false };
  try {
    const currentLocale = requestLanguage(await headers());
    const publication = await getInterfaceLanguages(currentLocale);
    if (!publication.locales.some((entry) => entry.code === locale)) return { ok: false };
    const url = new URL(href, 'https://navigation.oneaster.invalid');
    const fallback = await targetFallback(locale, url.pathname, currentLocale);
    return fallback === null
      ? { ok: true, href: `${url.pathname}${url.search}${url.hash}` }
      : { ok: true, href: fallback };
  } catch (error) {
    unstable_rethrow(error);
    return { ok: false };
  }
}
function safeTarget(href: unknown): href is string {
  if (
    typeof href !== 'string' ||
    href.length > 2048 ||
    !href.startsWith('/') ||
    href.startsWith('//') ||
    Array.from(href).some((character) => character === '\\' || character.charCodeAt(0) <= 32)
  )
    return false;
  try {
    const decoded = decodeURIComponent(href.split(/[?#]/)[0] ?? '');
    return (
      !decoded.startsWith('//') &&
      !Array.from(decoded).some(
        (character) =>
          character === '\\' || character.charCodeAt(0) <= 32 || character.charCodeAt(0) === 127,
      ) &&
      !decoded.split('/').some((part) => part === '.' || part === '..')
    );
  } catch {
    return false;
  }
}
async function targetFallback(
  locale: string,
  path: string,
  currentLocale: string | undefined,
): Promise<string | null> {
  if (path.startsWith('/blog/')) return blogTargetFallback(locale, path, currentLocale);
  if (!path.startsWith('/models/')) return null;
  const slug = path.slice('/models/'.length);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 120)
    throw new ContentReadError('rejected');
  try {
    await getPublishedModel(locale, slug);
    return null;
  } catch (error) {
    if (error instanceof ContentReadError && error.reason === 'not-found') return '/models';
    throw error;
  }
}

async function blogTargetFallback(
  locale: string,
  path: string,
  currentLocale: string | undefined,
): Promise<string | null> {
  const slug = readBlogPathSlug(path.slice('/blog/'.length));
  if (!slug) throw new ContentReadError('rejected');
  if (!currentLocale) return '/blog';
  if (currentLocale === locale) return null;
  try {
    const current = await getPublishedBlogPost(currentLocale, slug);
    const translated = current.post.translations.find((entry) => entry.locale === locale);
    return translated ? publishedBlogPostHref(translated.slug) : '/blog';
  } catch (error) {
    if (error instanceof ContentReadError && error.reason === 'not-found') return '/blog';
    throw error;
  }
}
