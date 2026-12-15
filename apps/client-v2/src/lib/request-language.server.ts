import 'server-only';
import { DEFAULT_LOCALE } from '../i18n/locale-registry';
import { isLanguageTag, isRouteLanguageTag } from './language-tag';

export function requestLanguage(headers: Pick<Headers, 'get'>) {
  const path = headers.get('x-oneaster-request-path');
  const [, pathPart] = path?.split('/') ?? [];
  const [pathLanguage] = pathPart?.split(/[?#]/) ?? [];
  if (path) {
    const routedLanguage = headers.get('x-next-intl-locale');
    if (isLanguageTag(routedLanguage)) return routedLanguage;
    return isRouteLanguageTag(pathLanguage) ? pathLanguage : DEFAULT_LOCALE;
  }
  const referer = headers.get('referer');
  if (referer) {
    try {
      const [, refererLanguage] = new URL(referer).pathname.split('/');
      if (isRouteLanguageTag(refererLanguage)) return refererLanguage;
    } catch {}
  }
  const accepted = headers.get('accept-language');
  return isLanguageTag(accepted) ? accepted : DEFAULT_LOCALE;
}
