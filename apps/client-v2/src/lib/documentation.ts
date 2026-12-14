export function getDocumentationHref(locale: string) {
  return `https://docs.oneaster.ai/${locale === 'zh' ? 'cn' : locale}`;
}

export function matchDocumentationPath(pathname: string) {
  return pathname.match(/^\/(?:([a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*)\/)?docs(?:\/|[?#]|$)/);
}
export function getDocumentationRedirect(pathname: string, locale?: string) {
  const match = matchDocumentationPath(pathname);
  if (!match) return null;
  const language = match[1] ?? locale;
  return language ? getDocumentationHref(language) : 'https://docs.oneaster.ai/';
}
