import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { dispatchPaymentsUpstream } from '../billing-e2e/dispatch-payments-upstream';
import { readAuthTestJson } from '../auth-e2e/read-auth-test-json';
import { respondAuthTest } from '../auth-e2e/respond-auth-test';
import { studioTestModels, studioTestPricing } from '../studio-e2e/studio-test-models';

interface TestKey {
  user_id: string;
  id: string;
  name: string;
  prefix: string;
  enabled: boolean;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
  budget_micro: string;
  spent_micro: string;
  reserved_micro: string;
  models: string[];
  status: string;
}
const resources = new Map<string, { keys: TestKey[]; nextId: number; userId: string }>();
export function accountResources(account: { id: string; username: string }) {
  let state = resources.get(account.username);
  if (!state) {
    state = { keys: [], nextId: 1, userId: account.id };
    resources.set(account.username, state);
  }
  return state;
}
export function readConsoleTestKeys(account: { id: string; username: string }) {
  return structuredClone(accountResources(account).keys);
}

function pageData(items: unknown[], parameters: URLSearchParams) {
  const page = Number(parameters.get('page') ?? 1);
  const size = Number(parameters.get('size') ?? 20);
  return {
    page,
    size,
    total: String(items.length),
    items: items.slice((page - 1) * size, page * size),
  };
}
const execution = ['completed', 'unknown', 'forwarding', 'rejected', 'reserved'];
function testRequests(parameters: URLSearchParams) {
  const to = Date.parse(parameters.get('to') ?? new Date().toISOString());
  const items = Array.from({ length: 121 }, (_, index) => {
    const state = execution[index % 5];
    let billing = 'reserved';
    if (state === 'completed' || state === 'unknown') billing = 'settled';
    if (state === 'rejected') billing = 'released';
    return {
      id: `018ff0de-cfea-40f0-9000-${String(index + 1).padStart(12, '0')}`,
      model: index % 2 ? 'test/fast' : 'test/precise',
      state,
      billing_state: billing,
      charge_micro: billing === 'settled' ? '1' : null,
      reservation_micro: '10',
      prompt_tokens: state === 'completed' ? '100' : null,
      completion_tokens: state === 'completed' ? '20' : null,
      duration_ms: state === 'completed' ? 123 : null,
      error_code: state === 'rejected' ? 'no_route' : null,
      created_at: new Date(to - (index + 1) * 60000).toISOString(),
    };
  });
  return items.filter(
    (item) =>
      (!parameters.has('state') || parameters.get('state') === item.state) &&
      (!parameters.has('billing_state') ||
        parameters.get('billing_state') === item.billing_state) &&
      (!parameters.has('model') || parameters.get('model') === item.model),
  );
}
function totals(items: ReturnType<typeof testRequests>) {
  const completed = items.filter((item) => item.state === 'completed').length;
  return {
    request_count: String(items.length),
    completed_count: String(completed),
    unknown_count: String(items.filter((item) => item.state === 'unknown').length),
    rejected_count: String(items.filter((item) => item.state === 'rejected').length),
    unresolved_count: '0',
    settled_count: String(items.filter((item) => item.billing_state === 'settled').length),
    released_count: String(items.filter((item) => item.billing_state === 'released').length),
    pending_count: String(items.filter((item) => item.billing_state === 'reserved').length),
    charge_micro: String(items.filter((item) => item.charge_micro !== null).length),
    held_micro: String(items.filter((item) => item.billing_state === 'reserved').length * 10),
    prompt_tokens: String(completed * 100),
    completion_tokens: String(completed * 20),
    cache_read_tokens: '0',
    cache_creation_tokens: '0',
    cache_read_reported_count: '0',
    cache_creation_reported_count: '0',
  };
}
function respondUsage(response: ServerResponse, parameters: URLSearchParams) {
  const summary = totals(testRequests(parameters));
  respondAuthTest(response, {
    from: parameters.get('from'),
    to: parameters.get('to'),
    interval: 'day',
    timezone: 'UTC',
    attribution: 'request_created_at',
    currency: 'CREDITS',
    micro_per_credit: 10000,
    summary,
    series: usageSeries(parameters, summary),
  });
}

function respondLedger(response: ServerResponse, parameters: URLSearchParams) {
  const items = Array.from({ length: 21 }, (_, index) => ({
    id: String(21 - index),
    request_id: null,
    event: index % 2 ? 'reserve' : 'credit',
    balance_delta_micro: index % 2 ? '0' : '1',
    reserved_delta_micro: index % 2 ? '1' : '0',
    reference: `entry-${21 - index}`,
    created_at: '2026-10-22T00:00:00Z',
  }));
  respondAuthTest(response, pageData(items, parameters));
}

function respondCsv(response: ServerResponse, parameters: URLSearchParams) {
  const items = testRequests(parameters);
  const rows = items.map((item) =>
    [item.id, item.model, item.state, item.billing_state, item.charge_micro ?? ''].join(','),
  );
  response
    .writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="oneaster-requests.csv"',
      'X-OneAster-Export-Rows': String(items.length),
      'X-OneAster-Export-From': parameters.get('from') ?? '',
      'X-OneAster-Export-To': parameters.get('to') ?? '',
      'X-OneAster-Micro-Per-Credit': '10000',
    })
    .end(`\ufeffid,model,state,billing_state,charge_micro\n${rows.join('\n')}`);
}

export async function dispatchConsoleUpstream(
  request: IncomingMessage,
  response: ServerResponse,
  account: { id: string; username: string },
): Promise<boolean> {
  const url = new URL(request.url ?? '/', 'https://localhost');
  const path = url.pathname;
  if (await dispatchPaymentsUpstream(request, response, account)) return true;
  if (path.startsWith('/core/v1/keys'))
    return dispatchKeys(request, response, accountResources(account));
  if (request.method !== 'GET') return false;
  if (path === '/core/v1/models')
    respondAuthTest(response, [
      ...['test/fast', 'test/fast-v2', 'test/precise', 'fixture-model', ...studioTestModels].map(
        studioTestPricing,
      ),
      { ...studioTestPricing('fixture-unavailable'), available: false },
    ]);
  else if (path === '/core/v1/requests')
    respondAuthTest(response, pageData(testRequests(url.searchParams), url.searchParams));
  else if (path === '/core/v1/usage') respondUsage(response, url.searchParams);
  else if (path === '/core/v1/ledger') respondLedger(response, url.searchParams);
  else if (path === '/core/v1/requests/export') respondCsv(response, url.searchParams);
  else return false;
  return true;
}

async function createTestKey(
  request: IncomingMessage,
  response: ServerResponse,
  state: ReturnType<typeof accountResources>,
) {
  const body = await readAuthTestJson(request);
  if (
    !body ||
    typeof body.name !== 'string' ||
    !Array.isArray(body.models) ||
    (body.budget_micro !== undefined && typeof body.budget_micro !== 'string')
  ) {
    respondAuthTest(response, null, 400);
    return;
  }
  const id = String(state.nextId++);
  const key = `oak_${randomBytes(32).toString('base64url')}`;
  const prefix = key.slice(0, 12);
  const expires =
    typeof body.expires_at === 'string'
      ? body.expires_at
      : new Date(Date.now() + 30 * 86400000).toISOString();
  state.keys.unshift({
    user_id: state.userId,
    id,
    name: body.name,
    prefix,
    enabled: true,
    created_at: new Date().toISOString(),
    expires_at: expires,
    revoked_at: null,
    budget_micro: typeof body.budget_micro === 'string' ? body.budget_micro : '',
    spent_micro: '0',
    reserved_micro: '0',
    models: body.models.filter((value): value is string => typeof value === 'string'),
    status: 'active',
  });
  respondAuthTest(response, { id, key, prefix, expires_at: expires, show_once: true }, 201);
}

function revokeTestKey(
  response: ServerResponse,
  state: ReturnType<typeof accountResources>,
  path: string,
) {
  const key = state.keys.find((item) => item.id === path.split('/').at(-1));
  if (!key) respondAuthTest(response, null, 404);
  else {
    key.status = 'revoked';
    key.enabled = false;
    key.revoked_at = new Date().toISOString();
    respondAuthTest(response);
  }
}

async function dispatchKeys(
  request: IncomingMessage,
  response: ServerResponse,
  state: ReturnType<typeof accountResources>,
): Promise<boolean> {
  const url = new URL(request.url ?? '/', 'https://localhost');
  const path = url.pathname;
  if (path === '/core/v1/keys/search' && request.method === 'GET') {
    const items = state.keys.filter(
      (item) =>
        (!url.searchParams.has('search') ||
          item.name.includes(url.searchParams.get('search') ?? '')) &&
        (!url.searchParams.has('status') || item.status === url.searchParams.get('status')) &&
        (!url.searchParams.has('model') ||
          item.models.length === 0 ||
          item.models.includes(url.searchParams.get('model') ?? '')),
    );
    respondAuthTest(response, pageData(items, url.searchParams));
  } else if (path === '/core/v1/keys' && request.method === 'POST')
    await createTestKey(request, response, state);
  else if (/^\/core\/v1\/keys\/\d+$/.test(path) && request.method === 'DELETE')
    revokeTestKey(response, state, path);
  else return false;
  return true;
}

function usageSeries(parameters: URLSearchParams, summary: ReturnType<typeof totals>) {
  const from = new Date(parameters.get('from') ?? '');
  from.setUTCHours(0, 0, 0, 0);
  const to = Date.parse(parameters.get('to') ?? '');
  const count = Math.ceil((to - from.getTime()) / 86400000);
  return Array.from({ length: count }, (_, index) => ({
    bucket_start: new Date(from.getTime() + index * 86400000).toISOString(),
    ...Object.fromEntries(
      Object.entries(summary).map(([key, value]) => [key, index === count - 1 ? value : '0']),
    ),
  }));
}
