import { localizedPath } from '../../src/lib/localized-path';
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { controlAuthTest } from './auth-control';
import { isLocale } from '../../src/i18n/locale-registry';
import type { AuthTestCredentials } from './auth-control';

export async function loginAuthTestUser(
  page: Page,
  credentials: AuthTestCredentials,
  target = '/console',
) {
  const [, pathLocale] = new URL(page.url()).pathname.split('/');
  const preference = (await page.context().cookies()).find(
    (cookie) => cookie.name === 'oneaster.locale',
  )?.value;
  let locale = isLocale(preference) ? preference : 'en';
  if (isLocale(pathLocale)) locale = pathLocale;
  const [, targetLocale] = target.split('/');
  if (isLocale(targetLocale)) {
    locale = targetLocale;
    target = target.slice(targetLocale.length + 1) || '/';
  }
  await page.goto(localizedPath(locale, `/login?next=${encodeURIComponent(target)}`));
  await page.locator('input[name="username"]').fill(credentials.username);
  await page.locator('input[name="password"]').fill(credentials.password);
  await page.locator('form button[type="submit"]').click();
  const destination = new URL(localizedPath(locale, target), page.url());
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === destination.pathname &&
      url.search === destination.search &&
      url.hash === destination.hash,
  );
}

export async function signInForTest(page: Page, target = '/console') {
  const credentials = {
    username: `e2e${randomUUID().replaceAll('-', '').slice(0, 14)}`,
    password: 'local-browser-password',
  };
  await controlAuthTest(page.request, credentials, { reset: true });
  await loginAuthTestUser(page, credentials, target);
  return credentials;
}
