import { isRouteLanguageTag } from '../../lib/language-tag';
import { localizedPath } from '../../lib/localized-path';
import { getAuthReturnTo } from './get-auth-return-to';

export type GitHubVerificationMethod = '2fa' | 'passkey';

export function gitHubLoginPage(
  locale: unknown,
  next: unknown,
  status?: 'verify' | 'failed' | 'existing',
) {
  const query = new URLSearchParams({ next: getAuthReturnTo(next) });
  if (status) query.set('github', status);
  return `${localizedAuthPath(locale, '/login')}?${query}`;
}

export function localizedAuthPath(locale: unknown, destination: string) {
  return isRouteLanguageTag(locale) ? localizedPath(locale, destination) : destination;
}
