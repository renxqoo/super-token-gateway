import { hasControlCharacters } from '../lib/validation';

export function readSystemErrorRetryPath(value: string | null | undefined) {
  if (
    !value ||
    value.length > 2048 ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    value.includes('\\') ||
    hasControlCharacters(value)
  )
    return null;
  try {
    const url = new URL(value, 'https://oneaster.invalid');
    const path = decodeURI(url.pathname);
    if (
      url.origin !== 'https://oneaster.invalid' ||
      /^\/(?:en\/)?(?:site-error|404)\/?$/.test(path) ||
      path.startsWith('//') ||
      path.includes('\\') ||
      hasControlCharacters(path)
    )
      return null;
    url.searchParams.delete('_rsc');
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}
