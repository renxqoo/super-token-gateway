import 'server-only';
import { parsePublicRichText } from '../../../components/content';
import {
  readPublicEnvelope,
  parseContentRecord,
  richTextMediaBindings,
  richTextRelationBindings,
} from '../../../lib/content/server';
import { parsePageTranslations, parsePublicSeo } from './parse-public-content.server';
import { contentLocale, invalidContent } from './content-values.server';

export async function getPublishedAbout(locale: string) {
  contentLocale(locale);
  const { data } = await readPublicEnvelope('/v1/public/about', { locale });
  if (data.about === null) return null;
  const row = parseContentRecord(data.about);
  const seo = parsePublicSeo(row.seo, `/${locale}/about`);
  const translations = parsePageTranslations(row.translations, {
    locale,
    allowIndex: seo.allowIndex,
    canonicalPath: seo.canonicalPath,
    contentUpdatedAt: row.updatedAt,
  });
  if (translations.some((t) => t.canonicalPath !== `/${t.locale}/about`)) invalidContent();
  const media = richTextMediaBindings(row.media);
  const relations = richTextRelationBindings(row.relations);
  try {
    const body = parsePublicRichText(row.data.body, { media, relations });
    if (!body?.children.length) return invalidContent();
    return { seo, translations, body };
  } catch {
    return invalidContent();
  }
}
