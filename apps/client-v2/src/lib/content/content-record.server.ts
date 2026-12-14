import 'server-only';
import { isContentTimestamp } from './content-timestamp';
import { isRecord } from '../validation';
import { ContentReadError } from './content-error';
import { isContentId } from './content-id';

export function parseContentRecord(value: unknown) {
  if (
    !isRecord(value) ||
    !isContentId(value.id) ||
    !isContentId(value.versionId) ||
    !isContentTimestamp(value.publishedAt) ||
    !isContentTimestamp(value.updatedAt) ||
    !isRecord(value.data) ||
    !isRecord(value.media) ||
    !isRecord(value.relations) ||
    !isRecord(value.seo) ||
    !Array.isArray(value.translations)
  )
    throw new ContentReadError('invalid-response');
  return {
    id: value.id,
    versionId: value.versionId,
    publishedAt: value.publishedAt,
    updatedAt: value.updatedAt,
    data: value.data,
    media: value.media,
    relations: value.relations,
    seo: value.seo,
    translations: value.translations,
  };
}
