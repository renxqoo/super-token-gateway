async function expectResponse(origin: string, path: string, status = 200) {
  const response = await fetch(`${origin}${path}`, {
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status !== status)
    throw new Error(`Release ${path} returned ${response.status}, expected ${status}`);
  return response;
}

async function verifyStaticAssets(origin: string, html: string) {
  const matches = [...html.matchAll(/\s(?:src|href)=["']([^"']*\/_next\/static\/[^"']+)["']/g)];
  const paths = [...new Set(matches.map((match) => match[1]).filter(Boolean))];
  if (paths.length === 0)
    throw new Error('Release landing page did not reference built static assets');
  for (const path of paths) {
    const url = new URL(path.replaceAll('&amp;', '&'), origin);
    if (url.origin !== origin) throw new Error('Release static asset points outside the app');
    const response = await expectResponse(origin, `${url.pathname}${url.search}`);
    if ((await response.arrayBuffer()).byteLength === 0)
      throw new Error(`Release static asset was empty: ${path}`);
  }
}

async function verifyAnonymousPlayground(origin: string) {
  const response = await expectResponse(origin, '/api/playground', 400);
  const body: unknown = await response.json();
  const cacheControl = (response.headers.get('cache-control') ?? '')
    .toLowerCase()
    .split(',')
    .map((value) => value.trim());
  const vary = (response.headers.get('vary') ?? '')
    .toLowerCase()
    .split(',')
    .map((value) => value.trim());
  if (
    !body ||
    typeof body !== 'object' ||
    Reflect.get(body, 'ok') !== false ||
    !cacheControl.includes('private') ||
    !cacheControl.includes('no-store') ||
    cacheControl.includes('public') ||
    !vary.includes('cookie')
  )
    throw new Error('Release playground did not reject anonymous requests with private caching');
}

export async function verifyReleaseResponses(origin: string) {
  for (const name of ['live', 'ready']) {
    const response = await expectResponse(origin, `/health/${name}`);
    const data: unknown = await response.json();
    if (!data || typeof data !== 'object' || !(name in data) || Reflect.get(data, name) !== true)
      throw new Error(`Release health check did not report ${name}=true`);
  }
  await verifyAnonymousPlayground(origin);
  const landing = await expectResponse(origin, '/');
  const html = await landing.text();
  if (!html.includes('<!DOCTYPE html>') && !html.includes('<html'))
    throw new Error('Release landing page did not render HTML');
  await verifyStaticAssets(origin, html);
}
