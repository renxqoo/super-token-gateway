import { createServer } from 'node:http';
import { expect, test } from 'vitest';
import { createAuthTestState } from '../create-auth-test-state';
import { dispatchGatewayUpstream } from '../dispatch-gateway-upstream';
import { handleAuthTestControl } from '../handle-auth-test-control';
import { gatewayHttpRequest } from '../gateway-http-request';

test('status fault control counts real requests, rejects malformed settings and resets to success', async () => {
  await withStatusFixture(async (origin) => {
    const read = () => gatewayHttpRequest(`${origin}/api/status`);
    const control = (settings: Record<string, unknown>) => changeStatus(origin, settings);
    expect((await read()).status).toBe(200);
    await control({ publicAuthStatusUnavailable: true });
    expect((await read()).status).toBe(503);
    expect(await (await control({})).json()).toMatchObject({ statusReadCount: 2 });
    expect((await control({ publicAuthStatusUnavailable: 'false' })).status).toBe(400);
    expect((await read()).status).toBe(503);
    expect(await (await control({ reset: true })).json()).toMatchObject({ statusReadCount: 0 });
    expect((await read()).status).toBe(200);
  });
});

test.each([
  ['OneAster-Status-First', 'OneAster-Status-Second'],
  ['OneAster-Status-Second', 'OneAster-Status-First'],
])('a status fault in %s does not alter another browser session %s', async (a, b) => {
  await withStatusFixture(async (origin) => {
    await changeStatus(origin, { publicAuthStatusUnavailable: true }, a);
    const [fault, healthy] = await Promise.all(
      [a, b].map((agent) =>
        gatewayHttpRequest(`${origin}/api/status`, { headers: { 'User-Agent': agent } }),
      ),
    );
    expect([fault.status, healthy.status]).toEqual([503, 200]);
    for (const agent of [a, b])
      expect(await (await changeStatus(origin, {}, agent)).json()).toMatchObject({
        statusReadCount: 1,
      });
  });
});

function changeStatus(origin: string, settings: Record<string, unknown>, agent?: string) {
  return gatewayHttpRequest(`${origin}/control`, {
    method: 'POST',
    headers: agent ? { 'User-Agent': agent } : {},
    body: JSON.stringify({ username: 'status-probe', ...settings }),
  });
}

async function withStatusFixture(check: (origin: string) => Promise<void>) {
  const state = createAuthTestState();
  const server = createServer((request, response) => {
    void (request.url === '/control'
      ? handleAuthTestControl(request, response, state)
      : dispatchGatewayUpstream(request, response, state));
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing server address');
    await check(`http://127.0.0.1:${address.port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}
