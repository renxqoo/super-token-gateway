const nativeSlug = /^[\p{L}\p{M}\p{N}_-]{1,128}$/u;
const fallbackSlug = /^~[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export function isBlogSlug(value: string): boolean {
  return value.length <= 128 && (nativeSlug.test(value) || fallbackSlug.test(value));
}

export function isEncodedArticleSlug(value: string): boolean {
  const decoded = readBlogPathSlug(value);
  return decoded !== null && encodeURIComponent(decoded) === value;
}

export function readBlogPathSlug(value: string): string | null {
  if (isBlogSlug(value)) return value;
  try {
    const decoded = decodeURIComponent(value);
    return isBlogSlug(decoded) ? decoded : null;
  } catch {
    return null;
  }
}
