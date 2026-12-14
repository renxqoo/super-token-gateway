import 'server-only';
import { cache } from 'react';
import { ContentReadError } from '../../lib/content/server';
import { getLanguagePublication } from './language-publication.server';
import { getLocaleMessages } from '../get-locale-messages';
import type { InterfaceMessages } from '../message-contract';

export const getInterfaceLanguages = cache((locale?: string) =>
  getLanguagePublication(undefined, locale),
);

export const getInterfaceMessages = cache(async (locale: string): Promise<InterfaceMessages> => {
  const publication = await getInterfaceLanguages(locale);
  if (!publication.locales.some((language) => language.code === locale))
    throw new ContentReadError('not-found');
  return getLocaleMessages(locale);
});
