import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { runNextAuthenticatedRequest } from '../../../../../../modules/auth/server';
import { GET } from '../route';

const issuer = 'https://core.example';
const auth = {
  user: { id: '42', issuer, username: 'reader', displayName: 'Reader' },
  accessToken: 'private-access',
  upstreamUrl: issuer,
  timeoutMs: 1000,
};
vi.mock('../../../../../../modules/auth/server', () => ({
  readAuthConfig: () => ({ ok: true, data: { appOrigin: 'https://oneaster.test' } }),
  runNextAuthenticatedRequest: vi.fn(),
}));

const teamId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const memberId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const otherId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const start = '1700000000';
const end = '1700003600';
const textRequest = {
  request_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  team_id: teamId,
  member_id: memberId,
  key_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  model: 'oneaster/text',
  state: 'succeeded',
  reserved_quota: '1200',
  charged_quota: '900',
  input_tokens: '23',
  output_tokens: '4',
  created_at: '2023-11-14T22:13:20Z',
  dispatched_at: '2023-11-14T22:13:20.000000001Z',
  finalized_at: '2023-11-14T22:13:24Z',
  quota_per_usd: '1000000',
};
const mediaRequest = {
  ...textRequest,
  request_id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
  key_id: null,
  model: null,
  state: 'settled',
  charged_quota: '400',
  input_tokens: null,
  output_tokens: null,
  created_at: '2023-11-14T22:14:00.000000999Z',
  dispatched_at: null,
  finalized_at: '2023-11-14T22:15:11Z',
};
const page = {
  team_id: teamId,
  member_id: memberId,
  items: [mediaRequest, textRequest],
  quota_per_usd: '1000000',
  page: 1,
  page_size: 100,
  has_more: false,
  start_timestamp: start,
  end_timestamp: end,
  timestamp_basis: 'request_created_at',
};

const fetcher = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.mocked(runNextAuthenticatedRequest).mockImplementation((operation) => operation(auth));
  fetcher.mockReset().mockImplementation(() => Promise.resolve(Response.json({ data: page })));
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => vi.unstubAllGlobals());

function read(search = `teamId=${teamId}&start=${start}&end=${end}`, headers = {}) {
  return GET(
    new Request(`https://oneaster.test/api/console/teams/memberRequests?${search}`, {
      headers: { 'X-OneAster-Owner': '42', 'X-OneAster-Issuer': issuer, ...headers },
    }),
    { params: Promise.resolve({ resource: 'memberRequests' }) },
  );
}

test('reads only the signed-in member’s first 100 request records from the selected enterprise and time window', async () => {
  const response = await read();
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(await response.json()).toEqual({ ok: true, data: page });
  expect(fetcher).toHaveBeenCalledTimes(1);
  const [[upstream, init]] = fetcher.mock.calls;
  expect(upstream instanceof Request ? upstream.url : upstream.toString()).toBe(
    `${issuer}/oneaster/v1/teams/${teamId}/requests?start_timestamp=${start}&end_timestamp=${end}&page=1&page_size=100`,
  );
  expect(init).toMatchObject({ method: 'GET', cache: 'no-store' });
  expect(new Headers(init?.headers).get('authorization')).toBe('Bearer private-access');
});

test('passes the billing page and size to Gateway and accepts the matching older records', async () => {
  const olderPage = { ...page, items: [textRequest], page: 2, page_size: 20 };
  fetcher.mockResolvedValue(Response.json({ data: olderPage }));

  const response = await read(`teamId=${teamId}&start=${start}&end=${end}&page=2&size=20`);

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, data: olderPage });
  const [[upstream]] = fetcher.mock.calls;
  expect(upstream instanceof Request ? upstream.url : upstream.toString()).toBe(
    `${issuer}/oneaster/v1/teams/${teamId}/requests?start_timestamp=${start}&end_timestamp=${end}&page=2&page_size=20`,
  );
});

test.each([
  ['0 requests', [], false],
  [
    '100 requests and more available',
    Array.from({ length: 100 }, (_, index) => ({
      ...textRequest,
      request_id: `dddddddd-dddd-4ddd-8ddd-${(100 - index).toString(16).padStart(12, '0')}`,
    })),
    true,
  ],
])('preserves a valid first page with %s', async (_label, items, hasMore) => {
  fetcher.mockResolvedValue(Response.json({ data: { ...page, items, has_more: hasMore } }));
  const response = await read();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ok: true, data: { items, has_more: hasMore } });
});

test.each([
  [`start=${start}&end=${end}`],
  [`teamId=${teamId}&start=0&end=${end}`],
  [`teamId=${teamId}&start=${start}`],
  [`teamId=${teamId}&start=${end}&end=${start}`],
  [`teamId=${teamId}&start=${start}&end=1702678401`],
  [`teamId=${teamId}&start=${start}&end=${end}&start=${start}`],
  [`teamId=${teamId}&start=${start}&end=${end}&member_id=${otherId}`],
  [`teamId=${teamId}&start=${start}&end=${end}&page=10001`],
  [`teamId=${teamId}&start=${start}&end=${end}&page=0`],
  [`teamId=${teamId}&start=${start}&end=${end}&page=1&page=2`],
  [`teamId=${teamId}&start=${start}&end=${end}&size=101`],
  [`teamId=${teamId}&start=${start}&end=${end}&size=0`],
  [`teamId=${teamId}&start=${start}&end=${end}&size=20&size=40`],
])(
  'rejects an invalid request scope or date window before accessing the Gateway (%s)',
  async (search) => {
    expect((await read(search)).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  },
);

test.each([{ 'X-OneAster-Owner': '43' }, { 'X-OneAster-Issuer': 'https://other.example' }])(
  'rejects request reads when the browser owner or issuer no longer matches the session (%j)',
  async (headers) => {
    const response = await read(undefined, headers);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { kind: 'session-changed' } });
    expect(fetcher).not.toHaveBeenCalled();
  },
);

test.each([
  ['another enterprise', { team_id: otherId, items: [] }],
  ['a different window', { end_timestamp: '1700003601' }],
  ['a different timestamp basis', { timestamp_basis: 'settlement_created_at' }],
  ['a different page', { page: 2 }],
  ['the wrong page size', { page_size: 20 }],
  ['an incomplete page claiming more items', { has_more: true }],
  ['an item from another enterprise', { items: [{ ...textRequest, team_id: otherId }] }],
  ['another member’s item', { items: [{ ...textRequest, member_id: otherId }] }],
  ['an invalid row date', { items: [{ ...textRequest, created_at: '2023-02-30T22:13:20Z' }] }],
  [
    'an item created at the exclusive end',
    { items: [{ ...textRequest, created_at: '2023-11-14T23:13:20Z' }] },
  ],
])('rejects Gateway evidence for %s', async (_label, change) => {
  fetcher.mockResolvedValue(Response.json({ data: { ...page, ...change } }));
  const response = await read();
  expect(response.status).toBe(502);
  expect(await response.json()).toEqual({ ok: false, error: { kind: 'invalid-response' } });
});

test('rejects a Gateway response with too many items for the requested page size', async () => {
  fetcher.mockResolvedValue(Response.json({ data: { ...page, page_size: 1 } }));
  const response = await read(`teamId=${teamId}&start=${start}&end=${end}&size=1`);
  expect(response.status).toBe(502);
  expect(await response.json()).toMatchObject({ error: { kind: 'invalid-response' } });
});

test.each([
  [404, 'team_request_not_found'],
  [503, 'team_member_requests_unavailable'],
])(
  'preserves Gateway status %s when membership or service availability rejects a read',
  async (status, code) => {
    fetcher.mockResolvedValue(
      Response.json({ error: { code, message: 'Unavailable' } }, { status }),
    );
    const response = await read();
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ ok: false, error: { upstreamCode: code } });
    expect(fetcher).toHaveBeenCalledTimes(1);
  },
);
