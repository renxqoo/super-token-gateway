import 'server-only';
import { cache } from 'react';
import { ContentReadError, readPublicEnvelope } from '../../lib/content/server';
import { parseNavigationMenus } from '../../modules/site/navigation.server';
import { parseLegalLinks } from './parse-legal-links';
import { isRecord } from '../../lib/validation';
import { parseLanguagePublication } from '../language-contract';
import { assertInterfaceMessages, type InterfaceMessages } from '../message-contract';

const readUncancelledDefaultEnvelope = cache((locale?: string) =>
  locale === undefined
    ? readPublicEnvelope('/v1/public/interface', {})
    : readPublicEnvelope('/v1/public/interface', {}, { locale }),
);

const readDefaultEnvelope = cache(async (signal?: AbortSignal, locale?: string) => {
  if (!signal) return readUncancelledDefaultEnvelope(locale);
  return locale === undefined
    ? readPublicEnvelope('/v1/public/interface', {}, signal)
    : readPublicEnvelope('/v1/public/interface', {}, { signal, locale });
});

export const readLanguagePublication = cache(async (signal?: AbortSignal, locale?: string) => {
  const envelope = await readDefaultEnvelope(signal, locale);
  try {
    const languages = parseLanguagePublication(envelope.data.languages);
    if (envelope.locale !== languages.defaultLocale) throw new Error('Invalid default locale');
    return languages;
  } catch {
    throw new ContentReadError('invalid-response');
  }
});

const readDefaultInterface = cache(async (locale?: string) => {
  const publication = parseInterface(await readDefaultEnvelope(undefined, locale));
  if (publication.locale !== publication.languages.defaultLocale)
    throw new ContentReadError('invalid-response');
  return publication;
});

export const readInterface = cache(async (locale?: string, requestLocale = locale) => {
  const defaultInterface = await readDefaultInterface(requestLocale);
  if (locale === undefined || locale === defaultInterface.locale) return defaultInterface;
  return parseInterface(await readPublicEnvelope('/v1/public/interface', { locale }));
});

const parsedInterfaces = new WeakMap<object, ReturnType<typeof parseInterfaceUncached>>();

function parseInterface(envelope: Awaited<ReturnType<typeof readPublicEnvelope>>) {
  const cached = parsedInterfaces.get(envelope.data);
  if (cached && cached.locale === envelope.locale && cached.revision === envelope.revision)
    return cached;
  const parsed = parseInterfaceUncached(envelope);
  parsedInterfaces.set(envelope.data, parsed);
  return parsed;
}

function parseInterfaceUncached(envelope: Awaited<ReturnType<typeof readPublicEnvelope>>) {
  try {
    const source = envelope.data;
    const languages = parseLanguagePublication(source.languages);
    if (!languages.locales.some((language) => language.code === envelope.locale))
      throw new ContentReadError('invalid-response');
    const messages = parseInterfacePart<InterfaceMessages>(() => {
      assertInterfaceMessages(source.messages);
      return { ...source.messages };
    }, {});
    return {
      locale: envelope.locale,
      revision: envelope.revision,
      initialized: source.initialized === true,
      languages,
      messages,
      site: isRecord(source.site) ? source.site : null,
      navigationMenus: parseInterfacePart(() => parseNavigationMenus(source.navigationMenus), {
        'site-header': null,
      }),
      legalLinks: parseInterfacePart(() => parseLegalLinks(source.legalLinks, languages), []),
    };
  } catch {
    throw new ContentReadError('invalid-response');
  }
}

function parseInterfacePart<T>(parse: () => T, empty: T): T {
  try {
    return parse();
  } catch {
    return empty;
  }
}
