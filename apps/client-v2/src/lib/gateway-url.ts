const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);

export function readGatewayBaseURL(value: string | undefined): string | null {
  if (!value || value !== value.trim() || /[\\\s%]/u.test(value)) return null;
  const match = /^(https?:\/\/[^/]+)(\/[^?#]*)?$/u.exec(value);
  if (!match || (match[2] && !/^(?:\/[A-Za-z0-9_-]+)*\/?$/u.test(match[2]))) return null;
  try {
    const url = new URL(value);
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback.has(url.hostname)))
    )
      return null;
    return `${url.origin}${url.pathname.replace(/\/$/u, '')}`;
  } catch {
    return null;
  }
}

export function gatewayURL(base: string, path: string): URL {
  const validated = readGatewayBaseURL(base);
  if (
    !validated ||
    !/^\/(?:api|v1|pg|kie\/v1|oneaster\/v1)\//u.test(path) ||
    /[\\#]/u.test(path) ||
    Array.from(path).some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    )
  ) {
    throw new TypeError('Invalid gateway URL');
  }
  const [pathname] = path.split('?');
  let decoded = pathname;
  for (let index = 0; index < 3; index++) {
    decoded = decodeURIComponent(decoded);
    if (
      decoded.split('/').some((part) => part === '.' || part === '..') ||
      decoded.includes('\\')
    ) {
      throw new TypeError('Invalid gateway path');
    }
    if (!/%[0-9a-f]{2}/iu.test(decoded)) break;
  }
  const url = new URL(`${validated}${path}`);
  const prefix = new URL(validated).pathname.replace(/\/$/u, '');
  if (url.origin !== new URL(validated).origin || !url.pathname.startsWith(`${prefix}/`)) {
    throw new TypeError('Invalid gateway target');
  }
  return url;
}
