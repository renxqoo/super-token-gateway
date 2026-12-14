import type { PublicAgreementLink } from '../../lib/content/contracts.generated';
import { isRecord } from '../../lib/validation';
import type { LanguagePublication } from '../language-contract';

export function parseLegalLinks(
  value: unknown,
  languages: LanguagePublication,
): PublicAgreementLink[] {
  if (!Array.isArray(value) || value.length > 1000) throw new Error('Invalid legal links');
  let previous = '';
  return value.map((item: unknown) => {
    if (
      !isRecord(item) ||
      Object.keys(item).length !== 4 ||
      Object.keys(item).some((key) => !['slug', 'title', 'locale', 'canonicalPath'].includes(key))
    )
      throw new Error('Invalid legal link');
    const { slug, title } = legalIdentity(item);
    const { locale: target, canonicalPath } = item;
    if (
      typeof target !== 'string' ||
      target.length > 80 ||
      target !== 'en' ||
      !languages.locales.some((language) => language.code === target) ||
      canonicalPath !== `/${target}/legal/${slug}` ||
      slug <= previous
    )
      throw new Error('Invalid legal link');
    previous = slug;
    return { slug, title, locale: target, canonicalPath };
  });
}

function legalIdentity(item: Record<string, unknown>) {
  const { slug, title } = item;
  if (
    typeof slug !== 'string' ||
    slug.length > 120 ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ||
    typeof title !== 'string' ||
    !title.trim() ||
    title.length > 256
  )
    throw new Error('Invalid legal link');
  return { slug, title };
}
