const UNSAFE_ENCODED_PATH_RE =
  /(?:^|\/)(?:%2e|(?:%2e|\.)(?:%2e|\.))(?=\/|$|[?#])|%5c|%(?:0[0-9a-f]|1[0-9a-f]|7f)/i;

export function hasAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function assertSafeRelativePath(path: string): string {
  if (
    !path.startsWith("/") ||
    path.includes("://") ||
    path.includes("..") ||
    path.includes("\\") ||
    path.includes("#") ||
    hasAsciiControlChar(path) ||
    UNSAFE_ENCODED_PATH_RE.test(path) ||
    path.startsWith("//")
  ) {
    throw new Error(`Unsafe provider relative path: ${path}`);
  }
  return path;
}
