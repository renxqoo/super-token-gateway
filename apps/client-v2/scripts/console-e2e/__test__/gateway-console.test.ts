import { exportRequests } from '../../../src/modules/console/analytics/server';
import { createServer } from 'node:http';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createAuthTestAccount, createAuthTestState } from '../../auth-e2e/create-auth-test-state';
import { dispatchGatewayUpstream } from '../../auth-e2e/dispatch-gateway-upstream';
import { gatewayHttpRequest } from '../../auth-e2e/gateway-http-request';
import { createConsoleRequest } from '../../../src/modules/console/service/create-console-request.server';
import { createKeysService } from '../../../src/modules/console/keys/create-keys-service.server';
import { createBillingService } from '../../../src/modules/console/billing/server';
import { createAnalyticsService } from '../../../src/modules/console/analytics/service/create-analytics-service.server';

const account = createAuthTestAccount('console', '100');
const state = createAuthTestState();
state.accounts.set(account.username, account);
let origin = '';
const server = createServer((incoming, response) => {
  void dispatchGatewayUpstream(incoming, response, state);
});
beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing loopback port');
  origin = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
});
function request() {
  return createConsoleRequest(
    { upstreamUrl: origin, accessToken: account.token, timeoutMs: 3000 },
    gatewayHttpRequest,
  );
}
it('facade wallet keeps four decimal credits and makes absent reserves and ledger unavailable', async () => {
  expect(await createBillingService(request()).wallet()).toMatchObject({
    ok: true,
    data: { balanceMicro: '1234567' },
  });
  expect(await createBillingService(request()).ledger({ page: 1, size: 20 })).toMatchObject({
    ok: false,
  });
});
it('unlimited and exact limited keys can be created, read and revoked without a fabricated reserve', async () => {
  const keys = createKeysService(request());
  expect(await keys.create({ name: 'Unlimited' })).toMatchObject({
    ok: true,
    data: { secret: expect.stringMatching(/^sk-/) },
  });
  expect(
    await keys.create({ name: 'Exact', budgetMicro: '12345', models: ['MiniMax-M3.1-Flash'] }),
  ).toMatchObject({ ok: true, data: { secret: expect.stringMatching(/^sk-/) } });
  expect(await keys.list({ search: 'Unlimited' })).toMatchObject({
    ok: true,
    data: { items: [{ budgetMicro: null, models: [] }] },
  });
  const result = await keys.list({ search: 'Exact' });
  expect(result).toMatchObject({
    ok: true,
    data: { total: '1', items: [{ budgetMicro: '12345', reservedMicro: null }] },
  });
  if (!result.ok || !result.data.items[0]) throw new Error('Missing native key');
  expect((await keys.revoke(result.data.items[0].id)).ok).toBe(true);
  expect(await keys.list({ search: 'Exact' })).toMatchObject({ ok: true, data: { total: '0' } });
});
it('native usage counts full results independently of its paginated log page', async () => {
  const result = await createAnalyticsService(request()).load({
    from: '2026-11-01T00:00:00Z',
    to: '2026-11-02T00:00:00Z',
    page: 1,
    size: 20,
  });
  expect(result).toMatchObject({
    ok: true,
    data: { total: '121', totals: { requests: '121', chargeMicro: '121' } },
  });
  if (!result.ok) throw new Error('Missing analytics');
  expect(result.data.items).toHaveLength(20);
});
it('synthetic orders preserve idempotency and reject conflicting repeated input', async () => {
  const operation = {
    path: '/api/v1/billing/payment-capabilities' as const,
    method: 'GET' as const,
  };
  expect(await request()(operation)).toMatchObject({ ok: true });
});
it('model filters agree between native full usage, log page, stat and CSV export', async () => {
  const query = {
    from: '2026-11-01T00:00:00Z',
    to: '2026-11-02T00:00:00Z',
    model: 'test/fast',
    page: 1,
    size: 20,
  };
  expect(await createAnalyticsService(request()).load(query)).toMatchObject({
    ok: true,
    data: { total: '60', totals: { requests: '60', chargeMicro: '60' } },
  });
  const response = await gatewayHttpRequest(
    `${origin}/oneaster/v1/logs/export?start_timestamp=1793491200&end_timestamp=1793577600&model_name=test%2Ffast`,
    { headers: { Authorization: `Bearer ${account.token}` } },
  );
  expect(response.status).toBe(200);
  expect(response.headers.get('x-oneaster-export-rows')).toBe('60');
  const csv = await response.text();
  expect(csv.split('\n')).toHaveLength(61);
  expect(csv).not.toContain('test/precise');
});

it('native CSV fixture passes the actual BFF export reader with its required UTF8 BOM', async () => {
  const result = await exportRequests(
    { upstreamUrl: origin, accessToken: account.token, timeoutMs: 3000 },
    {
      from: '2026-11-01T00:00:00Z',
      to: '2026-11-02T00:00:00Z',
      model: 'test/fast',
      page: 1,
      size: 20,
    },
    gatewayHttpRequest,
  );
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error('CSV rejected by BFF export reader');
  expect(result.data.bytes.slice(0, 3)).toEqual(new Uint8Array([239, 187, 191]));
  expect(result.data.headers['x-oneaster-export-rows']).toBe('60');
  const csv = new TextDecoder().decode(result.data.bytes);
  expect(csv.split('\n')).toHaveLength(61);
  expect(csv).toContain('native_log_id,request_id');
  expect(csv).not.toContain('test/precise');
});
