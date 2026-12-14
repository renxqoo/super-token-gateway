import 'server-only';
import { readPublicEnvelope, ContentReadError } from '../../lib/content/server';
import { parseAgreement } from './parse-agreement.server';

export async function readAgreement(slug: string, signal?: AbortSignal) {
  if (slug.length > 120 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug))
    throw new ContentReadError('not-found');
  const envelope = await readPublicEnvelope(
    `/v1/public/agreements/${slug}`,
    { locale: 'en' },
    signal,
  );
  return parseAgreement(envelope.data, 'en', slug);
}
