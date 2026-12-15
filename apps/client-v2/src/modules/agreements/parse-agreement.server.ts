import 'server-only';
import { parsePublicRichText } from '../../components/content';
import type { PublicRichTextNode } from '../../components/content';
import { isContentId } from '../../lib/content/content-id';
import {
  contentRecord as record,
  contentText as text,
  contentId as slugValue,
  contentLocale,
  contentTime,
  contentList as list,
  invalidContent as invalid,
  parsePublicSeo,
  parsePageTranslations,
  uniqueContent,
} from '../site/server';
import type { Agreement } from './agreement';

function exact(value: unknown, allowed: string[]) {
  const source = record(value);
  if (Object.keys(source).some((key) => !allowed.includes(key))) invalid();
  return source;
}
function localeValue(value: unknown) {
  const locale = contentLocale(value);
  if (locale.length > 80) invalid();
  return locale;
}
function requiredTime(value: unknown) {
  const time = contentTime(value);
  if (time === null) invalid();
  return time;
}
function businessDate(value: unknown) {
  const date = text(value, 10);
  const timestamp = Date.parse(`${date}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    date.startsWith('0000-') ||
    !Number.isFinite(timestamp) ||
    new Date(timestamp).toISOString().slice(0, 10) !== date
  )
    invalid();
  return date;
}
function agreementContent(value: unknown) {
  let content;
  try {
    content = parsePublicRichText(value);
  } catch {
    invalid();
  }
  if (!content) invalid();
  const positions: Record<string, readonly string[]> = {
    root: ['paragraph', 'heading', 'list'],
    listItem: ['text', 'link', 'paragraph', 'list'],
    list: ['listItem'],
    paragraph: ['text', 'link'],
    heading: ['text', 'link'],
    link: ['text'],
  };
  let nonempty = false;
  function visit(node: PublicRichTextNode, parent: string, depth: number) {
    if (depth > 16 || !positions[parent]?.includes(node.type)) invalid();
    if (node.type === 'heading' && node.level !== undefined && node.level !== 2 && node.level !== 3)
      invalid();
    if (node.type === 'text' && node.text.trim()) nonempty = true;
    if ('children' in node) node.children.forEach((child) => visit(child, node.type, depth + 1));
  }
  content.children.forEach((node) => visit(node, 'root', 1));
  if (!nonempty) invalid();
  return content;
}
export function parseAgreement(value: unknown, locale: string, slug: string): Agreement {
  localeValue(locale);
  slugValue(slug);
  const detail = exact(value, ['agreement']);
  const source = agreementSource(detail.agreement);
  if (!isContentId(source.id) || !isContentId(source.versionId) || source.slug !== slug) invalid();
  const contentLocales = uniqueContent(
    list(source.contentLocales, localeValue, 200),
    (entry) => entry,
  );
  if (locale !== 'en' || contentLocales.length !== 1 || contentLocales[0] !== 'en') invalid();
  const seoSource = exact(source.seo, [
    'title',
    'description',
    'canonicalPath',
    'allowIndex',
    'image',
  ]);
  if (seoSource.image !== null) record(seoSource.image);
  const seo = parsePublicSeo(seoSource, `/${locale}/legal/${slug}`, {
    allowEmptyDescription: true,
  });
  if (!Object.hasOwn(seoSource, 'image')) invalid();
  const updatedAt = requiredTime(source.updatedAt);
  const translationInput = agreementTranslations(source.translations, { contentLocales, slug });
  const translations = parsePageTranslations(translationInput, {
    locale,
    canonicalPath: seo.canonicalPath,
    allowIndex: seo.allowIndex,
    contentUpdatedAt: updatedAt,
  });
  if (translations.length !== contentLocales.length) invalid();
  return {
    id: source.id,
    versionId: source.versionId,
    slug,
    title: text(source.title, 256),
    lastUpdated: businessDate(source.lastUpdated),
    contentLocales,
    content: agreementContent(source.content),
    seo,
    translations,
    updatedAt,
  };
}

function agreementTranslations(
  input: unknown,
  { contentLocales, slug }: { contentLocales: string[]; slug: string },
) {
  return list(
    input,
    (item) => {
      const entry = exact(item, ['locale', 'slug', 'canonicalPath', 'updatedAt', 'allowIndex']);
      const target = localeValue(entry.locale);
      if (
        !contentLocales.includes(target) ||
        entry.slug !== slug ||
        entry.canonicalPath !== `/${target}/legal/${slug}`
      )
        invalid();
      requiredTime(entry.updatedAt);
      return entry;
    },
    200,
  );
}

function agreementSource(input: unknown) {
  return exact(input, [
    'id',
    'versionId',
    'slug',
    'title',
    'lastUpdated',
    'contentLocales',
    'content',
    'seo',
    'translations',
    'updatedAt',
  ]);
}
