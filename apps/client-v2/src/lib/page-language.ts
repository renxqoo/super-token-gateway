import { DEFAULT_LOCALE } from '../i18n/locale-registry';
import { isLanguageTag, isRouteLanguageTag } from './language-tag';

export function pageLanguage() {
  const [, pathLanguage] = window.location.pathname.split('/');
  if (isRouteLanguageTag(pathLanguage)) return pathLanguage;
  const htmlLanguage = document.documentElement.lang;
  return isLanguageTag(htmlLanguage) ? htmlLanguage : DEFAULT_LOCALE;
}

export function pageLanguageHeaders(initial?: HeadersInit, locale = pageLanguage()) {
  const headers = new Headers(initial);
  headers.set('Accept-Language', locale);
  return headers;
}

export function fetchPageApi(input: RequestInfo | URL, init: RequestInit = {}, locale?: string) {
  return fetch(input, { ...init, headers: pageLanguageHeaders(init.headers, locale) });
}
