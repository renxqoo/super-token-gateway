import { NextResponse } from 'next/server';
import { ContentReadError } from '../../../../lib/content/server';
import { localizedPath } from '../../../../lib/localized-path';
import { readHomePreview } from '../../../../modules/home/server';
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
  const query = new URL(request.url).searchParams;
  const locale = query.get('locale') ?? '';
  const grant = query.get('grant');
  if (query.size !== 2 || !isModelLocale(locale) || !validPreviewGrant(grant))
    return modelPreviewError('invalid_preview', 401);
  try {
    const { appOrigin } = readModelPreviewConfig();
    const { maxAge } = await readHomePreview(locale, grant, request.signal);
    const url = new URL(localizedPath(locale, '/'), appOrigin);
    url.searchParams.set('preview', 'home');
    const response = NextResponse.redirect(url, { status: 303, headers: MODEL_PREVIEW_HEADERS });
    response.cookies.set(PREVIEW_COOKIE, grant, modelPreviewCookieOptions(appOrigin, maxAge));
    return response;
  } catch (error) {
    if (error instanceof ContentReadError && error.reason === 'rejected')
      return modelPreviewError('invalid_preview', 401);
    if (error instanceof ContentReadError && error.reason === 'not-found')
      return modelPreviewError('not_found', 404);
    return modelPreviewError('preview_unavailable', 503);
  }
}
