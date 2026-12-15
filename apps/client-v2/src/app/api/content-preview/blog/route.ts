import { localizedPath } from '../../../../lib/localized-path';
import { NextResponse } from 'next/server';
import { ContentReadError } from '../../../../lib/content/server';
import {
  isBlogSlug,
  publishedBlogPostHref,
  readBlogPreviewPage,
} from '../../../../modules/blog/server';
import { isModelLocale } from '../../../../modules/model-content';
import {
  MODEL_PREVIEW_HEADERS,
  PREVIEW_COOKIE,
  modelPreviewCookieOptions,
  modelPreviewError,
  readModelPreviewConfig,
  validPreviewGrant,
} from '../../../../modules/model-content/server';

export async function GET(request: Request) {
  const parameters = previewParameters(request);
  if (!parameters) return modelPreviewError('invalid_preview', 401);
  const { slug, locale, grant } = parameters;
  try {
    const config = readModelPreviewConfig();
    const page = await readBlogPreviewPage(slug, locale, { grant, signal: request.signal });
    const maxAge = Math.floor((Date.parse(page.expiresAt) - Date.now()) / 1000);
    if (page.post.slug !== slug || page.locale !== locale || maxAge <= 0 || maxAge > 600)
      return modelPreviewError('invalid_preview', 401);
    const response = NextResponse.redirect(
      new URL(localizedPath(locale, publishedBlogPostHref(slug)), config.appOrigin),
      {
        status: 303,
        headers: MODEL_PREVIEW_HEADERS,
      },
    );
    response.cookies.set(
      PREVIEW_COOKIE,
      grant,
      modelPreviewCookieOptions(config.appOrigin, maxAge),
    );
    return response;
  } catch (error) {
    return previewFailure(error);
  }
}

function previewParameters(request: Request) {
  const query = new URL(request.url).searchParams;
  if (
    [...query].length !== 3 ||
    ['slug', 'locale', 'grant'].some((key) => query.getAll(key).length !== 1)
  )
    return null;
  const slug = query.get('slug') ?? '';
  const locale = query.get('locale') ?? '';
  const grant = query.get('grant');
  if (!validPreviewGrant(grant) || !isBlogSlug(slug) || !isModelLocale(locale)) return null;
  return { slug, locale, grant };
}

function previewFailure(error: unknown) {
  if (error instanceof ContentReadError && error.reason === 'rejected')
    return modelPreviewError('invalid_preview', 401);
  if (error instanceof ContentReadError && error.reason === 'not-found')
    return modelPreviewError('not_found', 404);
  return modelPreviewError('preview_unavailable', 503);
}
