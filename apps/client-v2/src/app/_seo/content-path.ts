import { ContentReadError } from '../../lib/content/server';
import type { PublicPageTranslation } from '../../modules/site';
export function publishedTranslationPath(entry: PublicPageTranslation, home = false) {
  const prefix = `/${entry.locale}`;
  if (
    (home && entry.canonicalPath !== prefix) ||
    (!home && (!entry.canonicalPath.startsWith(`${prefix}/`) || /[?#]/.test(entry.canonicalPath)))
  )
    throw new ContentReadError('invalid-response');
  return entry.canonicalPath.slice(prefix.length) || '/';
}
