import 'server-only';
import { cache } from 'react';
import { cookies } from 'next/headers';
import { ContentReadError } from '../../../../lib/content/server';
import { parseContentEnvelope } from '../../../../lib/content/content-envelope';
import { PREVIEW_COOKIE, validPreviewGrant } from '../../../model-content';
import { parsePublishedModel } from './parse-published-model.server';
import { record, text } from './model-values.server';
import { getPublishedModelPage, parseModelRelations } from './read-published-models.server';
import { readModelPreviewResponse } from './read-model-preview-response.server';

export async function readModelPreviewPage(slug: string, locale: string, grant: string) {
  const response = await readModelPreviewResponse({ slug, locale }, grant);
  const envelope = parseContentEnvelope(response.value, locale);
  const maxAge = Math.floor((Date.parse(response.expiresAt) - Date.now()) / 1000);
  if (maxAge <= 0 || maxAge > 600) throw new ContentReadError('rejected');
  return {
    locale,
    expiresAt: response.expiresAt,
    model: parsePublishedModel(envelope.data.model, { locale, slug, preview: true }),
    ...parseModelRelations(envelope.data, text(record(envelope.data.model).id), true),
    preview: true,
    maxAge,
  };
}

export const readModelPage = cache(async (locale: string, slug: string) => {
  const grant = (await cookies()).get(PREVIEW_COOKIE)?.value;
  if (validPreviewGrant(grant)) {
    try {
      return await readModelPreviewPage(slug, locale, grant);
    } catch (error) {
      if (!(error instanceof ContentReadError) || !['rejected', 'not-found'].includes(error.reason))
        throw error;
    }
  }
  return { ...(await getPublishedModelPage(locale, slug)), preview: false };
});
