import { hasControlCharacters } from '../../lib/validation';
import { localizedPath } from '../../lib/localized-path';
export const PREVIEW_COOKIE = 'oneaster.content-preview';
export const MODEL_PREVIEW_HEADERS = {
  'Cache-Control': 'private, no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

export function validPreviewGrant(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 43 &&
    value.length <= 1024 &&
    !/\s/.test(value) &&
    !hasControlCharacters(value)
  );
}

export function modelPreviewPath({ slug, locale }: { slug: string; locale: string }) {
  return localizedPath(locale, `/models/${slug}`);
}

export function modelPreviewCookieOptions(appOrigin: string, maxAge: number) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: appOrigin.startsWith('https:'),
    path: '/',
    maxAge,
  };
}

export function modelPreviewError(
  error: 'invalid_preview' | 'not_found' | 'preview_unavailable',
  status: 401 | 404 | 503,
) {
  return Response.json({ error }, { status, headers: MODEL_PREVIEW_HEADERS });
}
