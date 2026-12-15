import { ContentReadError } from './content-error';

export function parseContentOrigin(value: string | undefined) {
  if (value === undefined) return null;
  try {
    const url = new URL(value);
    if (
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      (url.protocol !== 'https:' &&
        !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    )
      throw new ContentReadError('configuration');
    return url.origin;
  } catch {
    throw new ContentReadError('configuration');
  }
}

export function assertContentOrigin(builtOrigin: string | null, runtimeValue?: string) {
  if (runtimeValue !== undefined && parseContentOrigin(runtimeValue) !== builtOrigin)
    throw new ContentReadError('configuration');
}
