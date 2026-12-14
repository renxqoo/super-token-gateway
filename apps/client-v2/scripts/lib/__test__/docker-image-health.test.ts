import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { resolve as resolvePath } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, expect, test } from 'vitest';

interface AnonymousResponse {
  status?: number;
  body?: string;
  cacheControl?: string;
  vary?: string;
}

const servers: ReturnType<typeof createServer>[] = [];
const execute = promisify(execFile);

async function verifyReleaseResponses(origin: string) {
  const entry = resolvePath('scripts/lib/docker-image-health.ts');
  await execute(
    process.execPath,
    [
      '--eval',
      `import { verifyReleaseResponses } from ${JSON.stringify(entry)}; await verifyReleaseResponses(${JSON.stringify(origin)});`,
    ],
    { timeout: 5000 },
  );
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.closeAllConnections();
          server.close((error) => (error ? reject(error) : resolve()));
        }),
    ),
  );
});

async function releaseServer(anonymous: AnonymousResponse = {}) {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? '/';
    requests.push(path);
    if (path === '/health/live' || path === '/health/ready') {
      response.setHeader('Content-Type', 'application/json');
      response.end(path === '/health/live' ? '{"live":true}' : '{"ready":true}');
    } else if (path === '/api/playground') {
      response.writeHead(anonymous.status ?? 400, {
        'Content-Type': 'application/json',
        'Cache-Control': anonymous.cacheControl ?? 'private, no-store',
        Vary: anonymous.vary ?? 'Cookie',
      });
      response.end(anonymous.body ?? '{"ok":false}');
    } else if (path === '/') {
      response.setHeader('Content-Type', 'text/html');
      response.end(
        '<!DOCTYPE html><html><style data-href="/_next/static/base.css /_next/static/route.css">body{color:black}</style><script src="/_next/static/app.js"></script></html>',
      );
    } else if (path === '/_next/static/app.js') {
      response.setHeader('Content-Type', 'application/javascript');
      response.end('globalThis.releaseReady = true;');
    } else {
      response.writeHead(404).end();
    }
  });
  servers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Release fixture did not listen');
  return { origin: `http://127.0.0.1:${address.port}`, requests };
}

test('regression: a valid anonymous playground rejection allows final release health and asset verification', async () => {
  const server = await releaseServer();
  await expect(verifyReleaseResponses(server.origin)).resolves.toBeUndefined();
  expect(server.requests).toContain('/_next/static/app.js');
});

test('regression: inline stylesheet identifiers are never requested as asset URLs', async () => {
  const server = await releaseServer();
  await expect(verifyReleaseResponses(server.origin)).resolves.toBeUndefined();
  expect(server.requests.filter((path) => path.startsWith('/_next/static/'))).toEqual([
    '/_next/static/app.js',
  ]);
});

test.each([200, 401, 405])(
  'release verification rejects an anonymous playground response with status %i',
  async (status) => {
    const server = await releaseServer({ status });
    await expect(verifyReleaseResponses(server.origin)).rejects.toThrow();
  },
);

test.each(['{"ok":true}', 'not JSON'])(
  'release verification rejects a successful or malformed playground rejection body: %s',
  async (body) => {
    const server = await releaseServer({ body });
    await expect(verifyReleaseResponses(server.origin)).rejects.toThrow();
  },
);

test.each(['public, max-age=60', 'private', 'public, private, no-store'])(
  'release verification rejects an anonymous playground rejection with unsafe cache policy: %s',
  async (cacheControl) => {
    const server = await releaseServer({ cacheControl });
    await expect(verifyReleaseResponses(server.origin)).rejects.toThrow();
  },
);

test('release verification rejects a playground rejection that does not vary by the session cookie', async () => {
  const server = await releaseServer({ vary: 'Accept-Encoding' });
  await expect(verifyReleaseResponses(server.origin)).rejects.toThrow();
});
