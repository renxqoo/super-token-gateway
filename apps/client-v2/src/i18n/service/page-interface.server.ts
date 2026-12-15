import 'server-only';
import { cache } from 'react';
import { notFound } from 'next/navigation';
import { ContentReadError, readAvailableContent } from '../../lib/content/server';
import { createUnavailableLanguages } from '../unavailable-language';
import { readInterface, readLanguagePublication } from './read-interface.server';

export const getPageInterface = cache(async (locale?: string) => {
  let publication: Awaited<ReturnType<typeof readInterface>> | undefined;
  try {
    publication = await (locale === undefined ? readInterface() : readInterface(undefined, locale));
    const target = locale ?? publication.locale;
    if (!publication.languages.locales.some((language) => language.code === target)) notFound();
    return target === publication.locale ? publication : await readInterface(target);
  } catch (error) {
    if (!(error instanceof ContentReadError)) throw error;
    const languages =
      publication?.languages ??
      (await readAvailableContent(
        locale === undefined
          ? readLanguagePublication()
          : readLanguagePublication(undefined, locale),
      )) ??
      createUnavailableLanguages(locale);
    const target = locale ?? languages.defaultLocale;
    if (!languages.locales.some((language) => language.code === target)) notFound();
    return {
      locale: target,
      revision: null,
      initialized: false,
      languages,
      messages: {},
      site: null,
      navigationMenus: { 'site-header': null },
      legalLinks: [],
    };
  }
});
