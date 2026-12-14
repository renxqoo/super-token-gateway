import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AuthTestAccount } from '../auth-e2e/auth-test-types';
import { readAuthTestJson } from '../auth-e2e/read-auth-test-json';
import { respondGatewayTest as reply } from '../auth-e2e/respond-auth-test';
import { accountResources } from './dispatch-console-upstream';
import { dispatchPaymentsUpstream } from '../billing-e2e/dispatch-payments-upstream';
import { dispatchStripeUpstream } from '../billing-e2e/dispatch-stripe-upstream';
import { stripeFixtureCreditMicro } from '../billing-e2e/stripe-fixture-state';

function credits(quota: bigint) {
  return `${quota / 10000n}.${(quota % 10000n).toString().padStart(4, '0')}`;
}
function keyMetadata(key: ReturnType<typeof accountResources>['keys'][number]) {
  const unlimited = key.budget_micro === '';
  const spent = BigInt(key.spent_micro),
    budget = unlimited ? null : BigInt(key.budget_micro);
  return {
    id: key.id,
    name: key.name,
    masked_key: key.prefix || null,
    enabled: key.enabled,
    status: key.status,
    unlimited_budget: unlimited,
    budget_credits: budget === null ? null : credits(budget),
    remaining_credits: budget === null ? null : credits(budget - spent),
    spent_credits: credits(spent),
    models: key.models,
    expires_at: key.expires_at || null,
    created_at: key.created_at,
  };
}
function money(quota: bigint) {
  return {
    quota: quota.toString(),
    quota_credits: credits(quota),
    quota_display: `${quota / 10000n}.${((quota % 10000n) / 100n).toString().padStart(2, '0')}`,
    quota_per_usd: 1000000,
  };
}
function logs(url: URL) {
  const end = Number(url.searchParams.get('end_timestamp') ?? Math.floor(Date.now() / 1000));
  return Array.from({ length: 121 }, (_, index) => ({
    id: index + 1,
    request_id: `test-request-${index + 1}`,
    model_name: index % 2 ? 'test/fast' : 'test/precise',
    type: 2,
    created_at: end - (index + 1) * 60,
    ...money(1n),
    prompt_tokens: 100,
    completion_tokens: 20,
    use_time: 1,
  })).filter(
    (item) =>
      !url.searchParams.get('model_name') || item.model_name === url.searchParams.get('model_name'),
  );
}

export async function dispatchGatewayConsole(
  request: IncomingMessage,
  response: ServerResponse,
  account: Pick<AuthTestAccount, 'id' | 'username' | 'role' | 'teamWorkspaces'>,
) {
  if (await dispatchStripeUpstream(request, response, account)) return true;
  if (await dispatchPaymentsUpstream(request, response, account)) return true;
  const url = new URL(request.url ?? '/', 'https://localhost');
  if (dispatchWorkspaceReads(response, url.pathname, account.teamWorkspaces)) return true;
  const path = url.pathname;
  const state = accountResources(account);
  if (path === '/oneaster/v1/account')
    reply(response, {
      id: account.id,
      username: account.username,
      display_name: account.username,
      email: '',
      role: account.role ?? 1,
      status: 1,
      group: 'default',
    });
  else if (path === '/oneaster/v1/wallet')
    reply(response, {
      balance_credits: credits(1234567n + stripeFixtureCreditMicro(account)),
      balance_display: credits(1234567n + stripeFixtureCreditMicro(account)).slice(0, -2),
      spent_credits: '0.0000',
      currency: 'CREDITS',
      credits_per_usd: 100,
      quota_per_usd: 1000000,
    });
  else if (await dispatchKeys(request, response, { state, account, url })) return true;
  else if (dispatchLogs(response, url)) return true;
  else return false;
  return true;
}

function dispatchWorkspaceReads(
  response: ServerResponse,
  path: string,
  workspaces: AuthTestAccount['teamWorkspaces'],
) {
  if (!workspaces) return false;
  if (path === '/oneaster/v1/teams/capabilities') {
    reply(response, {
      enabled: true,
      workspace_read: true,
      funding: false,
      funding_history_read: false,
      member_account_read: false,
      invitations: false,
      key_management: false,
      enterprise_keys: false,
      enterprise_streaming: false,
      usage: false,
    });
    return true;
  }
  const member = {
    workspace_type: 'team',
    team_id: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',
    name: 'Studio North',
    role: 'team_member',
    status: 'active',
  };
  const leader = {
    ...member,
    team_id: 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb',
    name: 'Harbor Lab',
    role: 'team_leader',
  };
  const items = { empty: [], member: [member], multiple: [member, leader] }[workspaces];
  const workspace = items.find((item) => path === `/oneaster/v1/teams/${item.team_id}`);
  if (workspace) {
    reply(response, workspace);
    return true;
  }
  if (path !== '/oneaster/v1/workspaces') return false;
  reply(response, {
    personal: { workspace_type: 'personal', team_id: null, role: 'owner' },
    teams_available: true,
    teams: { items, page: 1, page_size: 20, has_more: false },
  });
  return true;
}

function dispatchLogs(response: ServerResponse, url: URL) {
  const path = url.pathname;
  if (path === '/oneaster/v1/logs/export') {
    if (!url.searchParams.has('start_timestamp') || !url.searchParams.has('end_timestamp')) {
      reply(response, null, 400);
      return true;
    }
    const rows = logs(url).map(
      (item) =>
        `${item.id},${item.request_id},${new Date(item.created_at * 1000).toISOString()},${item.model_name},default,2,1,0.0001,0.00,100,20,true,1`,
    );
    response
      .writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="oneaster-logs.csv"',
        'Cache-Control': 'private, no-store',
        'X-OneAster-Export-Rows': String(rows.length),
      })
      .end(
        `\ufeffnative_log_id,request_id,created_at_utc,model_id,group,log_type,quota,credits,credits_display,prompt_tokens,completion_tokens,is_stream,duration_seconds\n${rows.join('\n')}`,
      );
  } else if (path === '/oneaster/v1/logs') {
    const items = logs(url),
      page = Number(url.searchParams.get('page') ?? 1),
      size = Number(url.searchParams.get('size') ?? 20);
    reply(response, {
      items: items.slice((page - 1) * size, page * size),
      total: items.length,
      page,
      size,
    });
  } else if (path === '/oneaster/v1/logs/stat')
    reply(response, { rpm: 1, tpm: 120, ...money(BigInt(logs(url).length)) });
  else if (path === '/oneaster/v1/dashboard') reply(response, personalDashboard(url));
  else return false;
  return true;
}

async function dispatchKeys(
  request: IncomingMessage,
  response: ServerResponse,
  {
    state,
    account,
    url,
  }: { state: ReturnType<typeof accountResources>; account: { id: string }; url: URL },
) {
  const path = url.pathname;
  if (path === '/oneaster/v1/keys' && request.method === 'GET') {
    const page = Number(url.searchParams.get('page') ?? 1),
      size = Number(url.searchParams.get('size') ?? 20);
    const items = state.keys.filter(
      (item) =>
        item.status !== 'revoked' &&
        (!url.searchParams.get('keyword') ||
          item.name.includes(url.searchParams.get('keyword') ?? '')),
    );
    reply(response, {
      items: items.slice((page - 1) * size, page * size).map(keyMetadata),
      total: items.length,
      page,
      size,
    });
  } else if (path === '/oneaster/v1/keys' && request.method === 'POST') {
    await createKey(request, response, { state, account });
  } else if (/^\/oneaster\/v1\/keys\/\d+$/.test(path)) {
    return dispatchKeyById(request, response, { state, id: path.split('/').at(-1) ?? '' });
  } else return false;
  return true;
}

async function dispatchKeyById(
  request: IncomingMessage,
  response: ServerResponse,
  { state, id }: { state: ReturnType<typeof accountResources>; id: string },
) {
  if (request.method === 'GET') {
    const key = state.keys.find((item) => item.id === id && item.status !== 'revoked');
    reply(response, key ? keyMetadata(key) : null, key ? 200 : 404);
  } else if (request.method === 'PATCH') {
    await patchKeyById(request, response, { state, id });
  } else if (request.method === 'DELETE') {
    const key = state.keys.find((item) => item.id === id);
    if (!key) reply(response, null, 404);
    else {
      key.status = 'revoked';
      key.enabled = false;
      reply(response, { deleted: true });
    }
  } else return false;
  return true;
}

function applyKeyConfigPatch(
  key: ReturnType<typeof accountResources>['keys'][number],
  body: Record<string, unknown>,
) {
  if (typeof body.name === 'string') key.name = body.name;
  if (Object.hasOwn(body, 'budget_credits')) {
    if (body.budget_credits === null) key.budget_micro = '';
    else if (typeof body.budget_credits === 'string') {
      const [whole, fraction = ''] = body.budget_credits.split('.');
      key.budget_micro = (BigInt(whole) * 10000n + BigInt(fraction.padEnd(4, '0'))).toString();
    }
  }
  if (stringArray(body.models)) key.models = body.models;
  if (Object.hasOwn(body, 'expires_at')) {
    key.expires_at = typeof body.expires_at === 'string' ? body.expires_at : '';
  }
}

async function patchKeyById(
  request: IncomingMessage,
  response: ServerResponse,
  { state, id }: { state: ReturnType<typeof accountResources>; id: string },
) {
  const key = state.keys.find((item) => item.id === id && item.status !== 'revoked');
  const body = await readAuthTestJson(request);
  if (!key) {
    reply(response, null, 404);
    return;
  }
  if (!body || Object.keys(body).length === 0) {
    reply(response, null, 400);
    return;
  }
  if (Object.hasOwn(body, 'enabled')) {
    if (Object.keys(body).length !== 1 || typeof body.enabled !== 'boolean') {
      reply(response, null, 400);
      return;
    }
    key.enabled = body.enabled;
    key.status = body.enabled ? 'active' : 'disabled';
    reply(response, keyMetadata(key));
    return;
  }
  applyKeyConfigPatch(key, body);
  reply(response, keyMetadata(key));
}

async function createKey(
  request: IncomingMessage,
  response: ServerResponse,
  { state, account }: { state: ReturnType<typeof accountResources>; account: { id: string } },
) {
  const body = await readAuthTestJson(request);
  if (!validKey(body)) {
    reply(response, null, 400);
    return;
  }
  const budget = typeof body.budget_credits === 'string' ? body.budget_credits : '';
  if (budget && !/^\d+(?:\.\d{1,4})?$/.test(budget)) {
    reply(response, null, 400);
    return;
  }
  const [whole, fraction = ''] = budget.split('.');
  const quota = budget ? BigInt(whole) * 10000n + BigInt(fraction.padEnd(4, '0')) : null;
  if (quota !== null && quota > 1234567n) {
    reply(response, null, 422);
    return;
  }
  const secret = `sk-${randomBytes(32).toString('base64url')}`;
  const key = {
    user_id: account.id,
    id: String(state.nextId++),
    name: body.name,
    prefix: `${secret.slice(0, 7)}**********${secret.slice(-4)}`,
    enabled: true,
    created_at: new Date().toISOString(),
    expires_at: typeof body.expires_at === 'string' ? body.expires_at : '',
    revoked_at: null,
    budget_micro: quota?.toString() ?? '',
    spent_micro: '0',
    reserved_micro: '0',
    models: stringArray(body.models) ? body.models : [],
    status: 'active',
  };
  state.keys.unshift(key);
  reply(response, { ...keyMetadata(key), key: secret }, 201);
}

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === 'string');
}

function validKey(
  body: Record<string, unknown> | null,
): body is Record<string, unknown> & { name: string } {
  return (
    body !== null &&
    typeof body.name === 'string' &&
    (body.models == null || stringArray(body.models)) &&
    (body.budget_credits == null || typeof body.budget_credits === 'string')
  );
}

function personalDashboard(url: URL) {
  const query = new URL(url);
  const model = query.searchParams.get('model');
  if (model) query.searchParams.set('model_name', model);
  const rows = logs(query);
  const start = Number(url.searchParams.get('start_timestamp'));
  const end = Number(url.searchParams.get('end_timestamp'));
  function aggregate(items: ReturnType<typeof logs>) {
    return {
      ...money(BigInt(items.length)),
      count: String(items.length),
      token_used: String(items.length * 120),
    };
  }
  const days = [...new Set(rows.map((row) => Math.floor(row.created_at / 86400) * 86400))].toSorted(
    (a, b) => a - b,
  );
  return {
    schema_version: '1',
    scope: 'personal',
    view: 'overview',
    window: {
      start_timestamp: start,
      end_timestamp: end,
      interval: 'day',
      timezone: 'UTC',
      bounds: '[start,end)',
      time_basis: 'native_hour_start',
    },
    quota_per_usd: '1000000',
    has_records: rows.length > 0,
    source: {
      name: 'native_hourly_quota_data',
      bucket_seconds: 3600,
      freshness: 'delayed_no_completeness_watermark',
      ledger: false,
    },
    summary: rows.length > 0 ? aggregate(rows) : null,
    series: days.map((bucket_start) => ({
      bucket_start,
      ...aggregate(
        rows.filter((row) => Math.floor(row.created_at / 86400) * 86400 === bucket_start),
      ),
    })),
    models: [...new Set(rows.map((row) => row.model_name))].map((model_name) => ({
      model_name,
      ...aggregate(rows.filter((row) => row.model_name === model_name)),
    })),
  };
}
