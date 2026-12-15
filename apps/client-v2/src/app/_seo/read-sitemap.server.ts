import 'server-only';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { MetadataRoute } from 'next';
import { connection } from 'next/server';
import { getLanguagePublication } from '../../i18n/server';
import { readContentExport, ContentReadError } from '../../lib/content/server';
import { contentBudgets } from '../../lib/content/content-policy';
import {
  contentRecord,
  contentLocale,
  contentText,
  contentTime,
  parsePageTranslations,
} from '../../modules/site/server';
import { resourceSitemapEntry, verifySitemapEntries } from './publication-sitemap';
import { publishedTranslationPath } from './content-path';
import type { SeoLanguage } from '../../lib/seo/page-metadata';
import { fitsSitemapXml } from './serialize-sitemap';

export const sitemapSections = ['pages', 'model', 'blog'] as const;
export const sitemapBuckets: readonly number[] = Array.from(
  { length: contentBudgets.sitemapShards },
  (_, id) => id,
);
type SitemapSection = (typeof sitemapSections)[number];
let pendingFullExport: ReturnType<typeof readContentExport> | undefined;

function readSitemapExport(bucket?: number) {
  return readContentExport('/v1/public/sitemap', bucket === undefined ? {} : { bucket });
}

function readFullSitemapExport() {
  pendingFullExport ??= readSitemapExport().finally(() => {
    pendingFullExport = undefined;
  });
  return pendingFullExport;
}

function readBucketExport(bucket: number) {
  return readSitemapExport(bucket).catch(async (error: unknown) => {
    if (!(error instanceof ContentReadError) || error.upstreamStatus !== 409) throw error;
    await delay(100);
    return readSitemapExport(bucket);
  });
}

export async function readSitemapFiles(origin: string): Promise<string[]> {
  await connection();
  const [items, { locales }] = await Promise.all([
    readFullSitemapExport().catch((error: unknown) => {
      if (
        error instanceof ContentReadError &&
        (error.reason === 'invalid-response' ||
          error.reason === 'unavailable' ||
          error.upstreamStatus === 409)
      )
        return null;
      throw error;
    }),
    getLanguagePublication(),
  ]);
  if (items !== null) {
    const sections = collectSitemapEntries(items, { origin, languages: locales });
    if (
      sitemapSections.every(
        (name) => sections[name].length <= contentBudgets.sitemapMaximumPaths,
      ) &&
      sitemapSections.every((name) => fitsSitemapXml(verifySitemapEntries(sections[name])))
    )
      return sitemapSections
        .filter((name) => sections[name].length > 0)
        .map((name) => `${name}.xml`);
  }
  const probe = collectBucketEntries(await readBucketExport(0), {
    origin,
    languages: locales,
    bucket: 0,
  });
  if (!fitsSitemapXml(probe)) throw new ContentReadError('invalid-response');
  return sitemapBuckets.map((bucket) => `${bucket}.xml`);
}

export async function readSitemap(
  origin: string,
): Promise<Record<SitemapSection, MetadataRoute.Sitemap>> {
  await connection();
  const [items, { locales }] = await Promise.all([
    readFullSitemapExport(),
    getLanguagePublication(),
  ]);
  const sections = collectSitemapEntries(items, { origin, languages: locales });
  for (const name of sitemapSections) verifySitemapEntries(sections[name]);
  return sections;
}

export async function readSitemapBucket(origin: string, bucket: number) {
  await connection();
  const [items, { locales }] = await Promise.all([
    readBucketExport(bucket),
    getLanguagePublication(),
  ]);
  return collectBucketEntries(items, { origin, languages: locales, bucket });
}

function collectBucketEntries(
  items: readonly unknown[],
  options: { origin: string; languages: readonly SeoLanguage[]; bucket: number },
) {
  const sections = collectSitemapEntries(items, options);
  return verifySitemapEntries(sitemapSections.flatMap((name) => sections[name]));
}

function collectSitemapEntries(
  items: readonly unknown[],
  {
    origin,
    languages,
    bucket,
  }: { origin: string; languages: readonly SeoLanguage[]; bucket?: number },
) {
  const sections: Record<SitemapSection, MetadataRoute.Sitemap> = {
    pages: [],
    model: [],
    blog: [],
  };
  for (const value of items) {
    const resource = parseSitemapResource(value, languages, bucket);
    const { locale, canonicalPath } = resource;
    const home = canonicalPath === `/${locale}`;
    const path = publishedTranslationPath(resource, home);
    const section = sitemapSection(path);
    sections[section].push(resourceSitemapEntry(origin, resource, { languages, home }));
  }
  return sections;
}

function parseSitemapResource(value: unknown, languages: readonly SeoLanguage[], bucket?: number) {
  const source = contentRecord(value);
  const locale = contentLocale(source.locale);
  const canonicalPath = contentText(source.canonicalPath, 2048);
  if (
    bucket !== undefined &&
    createHash('sha256').update(canonicalPath).digest().readUInt8(0) %
      contentBudgets.sitemapShards !==
      bucket
  )
    throw new ContentReadError('invalid-response');
  if (!languages.some((language) => language.code === locale))
    throw new ContentReadError('invalid-response');
  const current = {
    locale,
    canonicalPath,
    contentUpdatedAt: contentTime(source.updatedAt),
    allowIndex: true,
  };
  const translations = parsePageTranslations(source.translations, current);
  return { ...current, translations };
}

function sitemapSection(path: string): SitemapSection {
  if (/^\/models(?:\/|$)/.test(path)) return 'model';
  if (/^\/blog(?:\/|$)/.test(path)) return 'blog';
  if (path === '/' || path === '/pricing' || path === '/about' || /^\/legal\/[^/]+$/.test(path))
    return 'pages';
  throw new ContentReadError('invalid-response');
}
