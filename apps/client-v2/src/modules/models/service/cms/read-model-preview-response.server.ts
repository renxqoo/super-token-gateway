import 'server-only';
import { isContentTimestamp } from '../../../../lib/content/content-timestamp';
import { ContentReadError } from '../../../../lib/content/server';
import { readContentResponse } from '../../../../lib/content/content-http.server';
import { validPreviewGrant } from '../../../model-content';
import { normalizeIntegrationSelection } from '../../integration/integration-contract';
import { localeCode, modelSlug } from './model-values.server';

export async function readModelPreviewResponse(
  request: { slug: string; locale: string; selection?: Record<string, string> },
  grant: string,
  signal?: AbortSignal,
) {
  let selection: Record<string, string> = {};
  try {
    modelSlug(request.slug);
    localeCode(request.locale);
    selection = normalizeIntegrationSelection(request.selection ?? {});
  } catch {
    throw new ContentReadError('configuration');
  }
  if (!validPreviewGrant(grant)) throw new ContentReadError('configuration');
  const path = `/v1/preview/models/${request.slug}${request.selection ? '/integrations' : ''}`;
  const response = await readContentResponse(
    path,
    { locale: request.locale, ...selection },
    { grant, signal },
  );
  const { expiresAt } = response;
  if (!isContentTimestamp(expiresAt)) throw new ContentReadError('invalid-response');
  const maxAge = Math.floor((Date.parse(expiresAt) - Date.now()) / 1000);
  if (maxAge <= 0 || maxAge > 600) throw new ContentReadError('rejected');
  return { value: response.value, expiresAt, maxAge };
}
