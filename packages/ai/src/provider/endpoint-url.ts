export function joinBase(baseUrl: string, path: string): URL {
  const base = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const endpoint = base.endsWith("/v1") && path.startsWith("/v1/") ? path.slice(3) : path;
  return new URL(`${base}${endpoint}`);
}
