import createMiddleware from 'next-intl/middleware';
import { unstable_rethrow } from 'next/navigation';
import { NextResponse, type NextRequest } from 'next/server';
import { createLanguageRouting } from './i18n/routing';
import { getInterfaceLanguages } from './i18n/server';
import { getSystemErrorLocale } from './i18n/system-error-messages';
import { readSystemErrorRetryPath } from './i18n/system-error-recovery';
import { ContentReadError } from './lib/content/server';
import { createUnavailableLanguages } from './i18n/unavailable-language';
import { MODEL_PREVIEW_HEADERS, PREVIEW_COOKIE } from './modules/model-content/server';
import { getDocumentationRedirect } from './lib/documentation';
import { isRouteLanguageTag } from './lib/language-tag';
import { DEFAULT_LOCALE } from './i18n/locale-registry';

const routeEnglishHome = createMiddleware(createLanguageRouting(createUnavailableLanguages()));
const cachedLanguageMiddlewares = new Map<string, ReturnType<typeof createMiddleware>>();

function getLanguageMiddleware(publication: Parameters<typeof createLanguageRouting>[0]) {
  if (process.env.VITEST) return createMiddleware(createLanguageRouting(publication));
  const key = `${publication.defaultLocale}:${publication.locales.map((entry) => entry.code).join(',')}`;
  const existing = cachedLanguageMiddlewares.get(key);
  if (existing) return existing;
  const middleware = createMiddleware(createLanguageRouting(publication));
  if (cachedLanguageMiddlewares.size >= 32) {
    const oldest = cachedLanguageMiddlewares.keys().next().value;
    if (oldest !== undefined) cachedLanguageMiddlewares.delete(oldest);
  }
  cachedLanguageMiddlewares.set(key, middleware);
  return middleware;
}

export default async function proxy(request: NextRequest) {
  const documentation = getDocumentationRedirect(request.nextUrl.pathname);
  if (documentation) return NextResponse.redirect(documentation, 308);
  if (request.nextUrl.pathname.startsWith('/assets/home-v2/')) return NextResponse.next();
  const standalone = standaloneErrorResponse(request);
  if (standalone) return standalone;
  const { pathname } = request.nextUrl;
  const [, pathLanguage] = pathname.split('/');
  const locale = isRouteLanguageTag(pathLanguage) ? pathLanguage : DEFAULT_LOCALE;
  request.headers.set(
    'x-oneaster-request-path',
    `${request.nextUrl.pathname}${request.nextUrl.search}`,
  );
  request.headers.set(
    'x-oneaster-request-kind',
    request.headers.get('rsc') === '1' ? 'navigation' : 'document',
  );
  const response = await routePublishedPage(request, locale);
  if (
    request.cookies.has(PREVIEW_COOKIE) &&
    (request.nextUrl.searchParams.get('preview') === 'home' ||
      /^\/(?:[^/]+\/)?(?:models|blog)\/[^/]+\/?$/.test(pathname))
  ) {
    for (const [name, value] of Object.entries(MODEL_PREVIEW_HEADERS))
      response.headers.set(name, value);
  }
  return response;
}

async function routePublishedPage(request: NextRequest, locale: string) {
  if (request.nextUrl.pathname === '/' && ['GET', 'HEAD'].includes(request.method))
    return routeEnglishHome(request);
  try {
    const publication = await getInterfaceLanguages(locale);
    return getLanguageMiddleware(publication)(request);
  } catch (error) {
    unstable_rethrow(error);
    if (!(error instanceof ContentReadError)) throw error;
    if (!['GET', 'HEAD'].includes(request.method)) {
      return NextResponse.json(
        { error: 'Published content is unavailable' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    const response = getLanguageMiddleware(createUnavailableLanguages(locale))(request);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  }
}

function standaloneErrorResponse(request: NextRequest) {
  if (!/^\/(?:404|site-error)\/?$/.test(request.nextUrl.pathname)) return null;
  const retry = readSystemErrorRetryPath(request.nextUrl.searchParams.get('retry'));
  const status =
    request.nextUrl.pathname.startsWith('/site-error') &&
    request.nextUrl.searchParams.get('status') === '503'
      ? 503
      : 404;
  const requestHeaders = systemErrorHeaders(
    request,
    request.nextUrl.searchParams.get('locale'),
    status,
  );
  requestHeaders.delete('x-oneaster-error-retry');
  if (retry) requestHeaders.set('x-oneaster-error-retry', retry);
  const options = {
    status,
    request: {
      headers: requestHeaders,
    },
    headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' },
  };
  return request.nextUrl.pathname.startsWith('/404')
    ? NextResponse.rewrite(new URL('/site-error', request.url), options)
    : NextResponse.next(options);
}

function systemErrorHeaders(
  request: NextRequest,
  locale: string | null | undefined,
  status: 404 | 503,
) {
  const headers = new Headers(request.headers);
  headers.delete('x-oneaster-error-retry');
  headers.set('x-oneaster-error-locale', getSystemErrorLocale(locale ?? null));
  headers.set('x-oneaster-error-status', String(status));
  return headers;
}

export const config = {
  matcher: [
    '/((?!api(?:/|$)|_next(?:/|$)|_vercel(?:/|$)|health(?:/|$)|oauth(?:/|$)|apple-icon(?:/|$)|manifest\\.webmanifest$|.*\\.(?:ico|svg|png|jpg|jpeg|gif|webp|avif|mp4|webm|woff2?|ttf|otf|css|js|map|xml|txt)$).*)',
  ],
};
