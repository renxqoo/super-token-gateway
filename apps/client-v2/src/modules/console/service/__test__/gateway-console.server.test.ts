import { describe, expect, it, vi } from 'vitest';
import { createConsoleRequest, parseConsoleResponse } from '../create-console-request.server';

describe('gateway console transport', () => {
  it('reads console-api JSON payloads and preserves deployment prefix', async () => {
    const fetcher = vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json({ available_atoms: '1000000000000000000' })),
    );
    const request = createConsoleRequest(
      { accessToken: 'token', upstreamUrl: 'https://example.com/gateway-test', timeoutMs: 1000 },
      fetcher,
    );
    expect(await request({ path: '/api/v1/billing-accounts/ba-1/wallet' })).toEqual({
      ok: true,
      data: { available_atoms: '1000000000000000000' },
    });
    expect(fetcher.mock.calls[0]?.[0] instanceof URL ? fetcher.mock.calls[0][0].href : '').toBe(
      'https://example.com/gateway-test/api/v1/billing-accounts/ba-1/wallet',
    );
  });

  it('parses structured console-api business errors', async () => {
    expect(
      await parseConsoleResponse(
        Response.json(
          { error: { code: 'invalid_query', message: 'Invalid query' } },
          { status: 400 },
        ),
      ),
    ).toEqual({
      ok: false,
      error: {
        kind: 'business',
        httpStatus: 400,
        upstreamCode: 'invalid_query',
        message: 'Invalid query',
      },
    });
  });
});

it('forwards verified Origin and Idempotency-Key for org mutations', async () => {
  const fetcher = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ id: 'inv-1' })));
  const origin = 'https://console.example.com';
  const teamId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
  const operationId = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
  const request = createConsoleRequest(
    { accessToken: 'token', upstreamUrl: 'https://example.com', timeoutMs: 1000, origin },
    fetcher,
  );
  await request({
    path: `/api/v1/orgs/${teamId}/invitations`,
    method: 'POST',
    idempotencyKey: operationId,
    body: { email: 'alice@example.com', role: 'DEVELOPER' },
  });
  const headers = new Headers(fetcher.mock.calls[0]?.[1]?.headers);
  expect(headers.get('origin')).toBe(origin);
  expect(headers.get('idempotency-key')).toBe(operationId);
  expect(headers.get('authorization')).toBe('Bearer token');
  expect(fetcher.mock.calls[0]?.[1]?.body).toBe('{"email":"alice@example.com","role":"DEVELOPER"}');
});
