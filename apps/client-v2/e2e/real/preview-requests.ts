import { isPublicContract } from '../../src/lib/content/content-envelope';
import type { readRealPreviewConfig } from '../../scripts/real-service-e2e/config';
import { readBytes, realRecord, realRequest } from './content-http';

type PreviewAccess = ReturnType<typeof readRealPreviewConfig>;
export const REAL_PREVIEW_COOKIE = 'oneaster.content-preview';
export function requestRealPreview(input: {
  appOrigin: string;
  slug: string;
  locale: string;
  grant: string;
}) {
  return realRequest(input.appOrigin, '/api/content-preview', {
    query: { slug: input.slug, locale: input.locale, grant: input.grant },
  });
}
export function previewPrivacy(response: Response) {
  return {
    cache: response.headers.get('Cache-Control') === 'private, no-store',
    robots: response.headers.get('X-Robots-Tag') === 'noindex, nofollow',
    referrer: response.headers.get('Referrer-Policy') === 'no-referrer',
  };
}

export async function privateRecord(response: Response) {
  try {
    if (!/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? ''))
      throw new Error('Invalid JSON type');
    return realRecord(
      JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(await readBytes(response, 2_097_152)),
      ),
    );
  } catch {
    throw new Error('The real preview service returned an invalid JSON object');
  } finally {
    if (response.body && !response.body.locked) await response.body.cancel().catch(() => {});
  }
}
export async function readRealDraft(input: {
  access: Pick<PreviewAccess, 'cmsOrigin' | 'slug' | 'locale'>;
  grant: string;
}) {
  const response = await realRequest(
    input.access.cmsOrigin,
    `/v1/preview/models/${input.access.slug}`,
    { query: { locale: input.access.locale }, headers: { Authorization: `Bearer ${input.grant}` } },
  );
  const expiresAt = response.headers.get('x-preview-expires-at');
  const envelope = await privateRecord(response);
  if (
    !isPublicContract(envelope.contractVersion) ||
    envelope.locale !== input.access.locale ||
    typeof envelope.revision !== 'string' ||
    !/^[a-f0-9]{64}$/.test(envelope.revision) ||
    !expiresAt ||
    !Number.isFinite(Date.parse(expiresAt))
  )
    throw new Error('The real CMS returned an invalid private aggregate');
  return {
    model: realRecord(realRecord(envelope.data).model),
    contractVersion: envelope.contractVersion,
    revision: envelope.revision,
    expiresAt,
  };
}

export function realPreviewCookie(input: {
  response: { headers: Pick<Headers, 'get'> };
  grant: string;
  appOrigin: string;
}) {
  const segments = (input.response.headers.get('Set-Cookie') ?? '')
    .split(';')
    .map((part) => part.trim());
  const first = segments.shift() ?? '';
  const separator = first.indexOf('=');
  const name = first.slice(0, separator);
  const value = first.slice(separator + 1);
  const attributes = new Map(
    segments.map((part) => {
      const index = part.indexOf('=');
      return [
        index === -1 ? part.toLowerCase() : part.slice(0, index).toLowerCase(),
        index === -1 ? '' : part.slice(index + 1),
      ];
    }),
  );
  const maxAge = attributes.get('max-age') ?? '';
  const secure = new URL(input.appOrigin).protocol === 'https:';
  if (
    name !== REAL_PREVIEW_COOKIE ||
    value !== input.grant ||
    !attributes.has('httponly') ||
    attributes.get('samesite')?.toLowerCase() !== 'lax' ||
    attributes.get('path') !== '/' ||
    attributes.has('domain') ||
    attributes.has('secure') !== secure ||
    !/^[1-9]\d*$/.test(maxAge) ||
    Number(maxAge) > 600
  )
    throw new Error('The real preview response did not establish the required scoped cookie');
  return {
    name,
    value,
    url: input.appOrigin,
    httpOnly: true,
    sameSite: 'Lax' as const,
    secure,
    expires: Math.floor(Date.now() / 1000) + Number(maxAge),
  };
}
