import { locale as readRootLocale } from 'next/root-params';
import { getRequestConfig } from 'next-intl/server';
import { getPageInterface } from './server';
import { createTranslationWarningReporter, translationKey } from './message-fallback';

export default getRequestConfig(async ({ locale: explicit }) => {
  const publication = await getPageInterface(explicit ?? (await readRootLocale()));
  return {
    locale: publication.locale,
    messages: publication.messages,
    timeZone: 'UTC',
    onError: createTranslationWarningReporter(),
    getMessageFallback: translationKey,
  };
});
