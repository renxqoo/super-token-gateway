import { unstable_getResponseFromNextConfig } from 'next/experimental/testing/server';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { blockCrossSiteDEV } from 'next/dist/server/lib/router-utils/block-cross-site-dev';
import { expect, test, vi } from 'vitest';
import config from '../../next.config';

test('authentication Server Function arguments are excluded from development logs', () => {
  expect(config.logging && config.logging.serverFunctions).toBe(false);
});

test.each([
  { origin: 'http://192.168.110.207:4187', blocked: false },
  { origin: 'http://127.0.0.1:4187', blocked: false },
  { origin: 'http://localhost:4187', blocked: false },
  { origin: 'http://192.168.110.208:4187', blocked: true },
  { origin: 'https://untrusted.example.com', blocked: true },
])('IP access HMR origin $origin is blocked: $blocked', ({ origin, blocked }) => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const socket = new Socket();
  const request = new IncomingMessage(socket);
  const response = new ServerResponse(request);
  request.url = '/_next/hmr';
  request.headers.origin = origin;

  try {
    expect(blockCrossSiteDEV(request, response, config.allowedDevOrigins, 'localhost')).toBe(
      blocked,
    );
    expect(response.statusCode).toBe(blocked ? 403 : 200);
  } finally {
    response.end();
    request.destroy();
    socket.destroy();
  }
});

test.each([
  ['/en', '/'],
  ['/en/', '/'],
  ['/en/models/example', '/models/example'],
  ['/en/models/example/', '/models/example'],
  ['/EN/models/example', '/models/example'],
  ['/%65n/models/example', '/models/example'],
])('legacy address %s permanently redirects to %s and keeps the query', async (legacy, target) => {
  const origin = 'https://oneaster.test';
  const search = '?tag=a&q=%2B';
  const response = await unstable_getResponseFromNextConfig({
    url: `${origin}${legacy}${search}`,
    nextConfig: config,
  });
  expect(response.status).toBe(308);
  expect(response.headers.get('location')).toBe(`${origin}${target}${search}`);
});

test('next config disables x-powered-by, covers AI crawlers in htmlLimitedBots, and sets security/cache headers', async () => {
  expect(config.poweredByHeader).toBe(false);
  expect(config.htmlLimitedBots).toBeInstanceOf(RegExp);
  for (const bot of ['Googlebot', 'GPTBot', 'OAI-SearchBot', 'ClaudeBot', 'PerplexityBot']) {
    expect(config.htmlLimitedBots?.test(bot)).toBe(true);
  }
  const mdResponse = await unstable_getResponseFromNextConfig({
    url: 'https://oneaster.test/terms.zh.md',
    nextConfig: config,
  });
  expect(mdResponse.headers.get('x-robots-tag')).toBe('noindex, nofollow');
  const assetResponse = await unstable_getResponseFromNextConfig({
    url: 'https://oneaster.test/assets/sample.webp',
    nextConfig: config,
  });
  expect(assetResponse.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
  expect(assetResponse.headers.get('x-content-type-options')).toBe('nosniff');
});
