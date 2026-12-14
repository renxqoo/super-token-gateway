import 'server-only';
import { cache } from 'react';
import { locale as readLocale } from 'next/root-params';
import { notFound } from 'next/navigation';
import { getPageInterface } from '../../../i18n/server';
import { readAvailableContent } from '../../../lib/content/server';
import { getPublishedHome } from '../../../modules/home/server';
export const readPublicLocale = cache(async () => {
  const locale = await readLocale();
  if (!locale) notFound();
  await getPageInterface(locale);
  return locale;
});
export const readPublishedHome = cache(async (locale: string) =>
  readAvailableContent(getPublishedHome(locale)),
);
