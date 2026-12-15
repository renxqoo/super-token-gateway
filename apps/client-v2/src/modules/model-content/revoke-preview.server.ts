import 'server-only';
import { ContentReadError } from '../../lib/content/server';
import { readContentResponse } from '../../lib/content/content-http.server';
import { isRecord } from '../../lib/validation';
import { validPreviewGrant } from './preview-contract';

export async function revokePreviewGrant(grant: string, locale?: string) {
  if (!validPreviewGrant(grant)) throw new ContentReadError('configuration');
  const { value } = await readContentResponse(
    '/v1/preview/revoke',
    {},
    { grant, method: 'POST', locale },
  );
  if (
    !isRecord(value) ||
    value.success !== true ||
    !isRecord(value.data) ||
    value.data.revoked !== true
  )
    throw new ContentReadError('invalid-response');
}
