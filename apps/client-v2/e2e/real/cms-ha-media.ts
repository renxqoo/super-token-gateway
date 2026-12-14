import { createHash } from 'node:crypto';
import { readBytes, realRecord, realRequest, realString } from './content-http';

export function haMedia(model: Record<string, unknown>, privateMedia = false) {
  const media = Object.values(realRecord(model.media)).map(realRecord);
  const binding = media.find(
    (item) => typeof item.mimeType === 'string' && /^(image|audio|video)\//.test(item.mimeType),
  );
  if (!binding)
    throw new Error(
      'CMS HA acceptance requires at least one real bound media asset on the source model',
    );
  const bindingId = realString(binding.bindingId, 'binding UUID');
  const expected = `/v1/${privateMedia ? 'preview' : 'public'}/media/${bindingId}`;
  if (
    binding.url !== expected ||
    typeof binding.digest !== 'string' ||
    typeof binding.bytes !== 'number'
  )
    throw new Error('The HA media binding is invalid');
  return {
    path: expected,
    digest: binding.digest,
    bytes: binding.bytes,
    mimeType: realString(binding.mimeType, 'media type'),
  };
}
export async function verifyHaMedia(
  origin: string,
  asset: ReturnType<typeof haMedia>,
  grant?: string,
) {
  const headers: Record<string, string> = grant ? { Authorization: `Bearer ${grant}` } : {};
  const response = await realRequest(origin, asset.path, { headers });
  if (
    response.status !== 200 ||
    response.headers.get('content-type')?.split(';')[0] !== asset.mimeType
  )
    throw new Error('A CMS HA node could not serve its bound media');
  const bytes = await readBytes(response, 20_971_520);
  if (
    bytes.length !== asset.bytes ||
    createHash('sha256').update(bytes).digest('hex') !== asset.digest
  )
    throw new Error('CMS HA shared media bytes failed digest validation');
  const head = await realRequest(origin, asset.path, { method: 'HEAD', headers });
  await head.body?.cancel();
  if (head.status !== 200 || Number(head.headers.get('content-length')) !== bytes.length)
    throw new Error('CMS HA media HEAD differs from its stored artifact');
  const range = await realRequest(origin, asset.path, {
    headers: { ...headers, Range: 'bytes=0-0' },
  });
  if (range.status !== 206 || range.headers.get('content-range') !== `bytes 0-0/${bytes.length}`)
    throw new Error('CMS HA media range handling failed');
  const first = await readBytes(range, 1);
  if (first.length !== 1 || first[0] !== bytes[0])
    throw new Error('CMS HA media range returned different bytes');
  return asset.digest;
}
