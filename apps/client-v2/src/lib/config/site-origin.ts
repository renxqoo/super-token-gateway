export function readSiteOrigin(
  value: string | undefined = process.env.ONEASTER_SITE_ORIGIN ?? process.env.ONEASTER_APP_ORIGIN,
) {
  if (!value) return null;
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
    throw new Error('Invalid site origin');
  return url.origin;
}

export function assertSiteOrigin(builtOrigin: string | null, runtimeValue?: string) {
  if (runtimeValue !== undefined && readSiteOrigin(runtimeValue) !== builtOrigin)
    throw new Error('ONEASTER_SITE_ORIGIN must match the build configuration');
}
