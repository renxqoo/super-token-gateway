import { expect, test, vi } from 'vitest';
import type { ConsoleRequest, ConsoleRequestInput } from '../../service/server';
import { readTeam, teamReadParameters, writeTeam } from '../server';

const teamId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const memberId = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
const operationId = 'cccccccc-cccc-4ccc-cccc-cccccccccccc';
const keyId = 'dddddddd-dddd-4ddd-dddd-dddddddddddd';
const secondTeamId = 'eeeeeeee-eeee-4eee-eeee-eeeeeeeeeeee';

test('allocates credits with the selected member, exact decimal amount and operation UUID', async () => {
  const request = vi.fn<ConsoleRequest>().mockResolvedValue({
    ok: true,
    data: {
      operation_id: operationId,
      team_id: teamId,
      member_id: memberId,
      kind: 'allocate',
      amount_quota: '120345',
      reference: 'Team budget',
      created_at: '2026-11-20T12:00:00Z',
    },
  });
  const result = await writeTeam(request, {
    kind: 'allocate',
    teamId,
    memberId,
    operationId,
    amount: '12.0345',
    reference: ' Team budget ',
  });
  expect(request).toHaveBeenCalledExactlyOnceWith({
    path: `/oneaster/v1/teams/${teamId}/allocations`,
    method: 'POST',
    idempotencyKey: operationId,
    body: { member_id: memberId, amount_credits: '12.0345', reference: 'Team budget' },
  });
  expect(result).toEqual({ ok: true, data: { operationId, teamId, resourceId: memberId } });
});

test('rejects malformed money and stale version inputs before requesting the gateway', async () => {
  const request = vi.fn<ConsoleRequest>();
  const inputs = [
    { kind: 'reclaim', teamId, memberId, operationId, amount: '1E3', reference: 'Reclaim' },
    { kind: 'revokeKey', teamId, keyId, operationId, version: '9223372036854775808' },
  ];
  for (const input of inputs)
    expect(await writeTeam(request, input)).toMatchObject({
      ok: false,
      error: { kind: 'validation' },
    });
  expect(request).not.toHaveBeenCalled();
});

test('uses the documented wire options for an all-models perpetual team key and accepts its receipt', async () => {
  const input = {
    kind: 'createKey',
    teamId,
    operationId,
    name: 'Team integration',
    expiresAt: 'never',
  };
  const secret = `oatk_${keyId}_${'a'.repeat(43)}`;
  const request = vi.fn<ConsoleRequest>().mockResolvedValue({
    ok: true,
    data: {
      operation_id: operationId,
      kind: 'create',
      reused: false,
      key: {
        key_id: keyId,
        team_id: teamId,
        member_id: memberId,
        login_user_id: '42',
        name: 'Team integration',
        models: [],
        expires_at: '0',
        status: 'active',
        version: '1',
      },
      secret,
    },
  });

  expect(await writeTeam(request, { ...input, models: [] })).toEqual({
    ok: true,
    data: { operationId, teamId, resourceId: keyId, secret },
  });
  expect(request).toHaveBeenCalledExactlyOnceWith({
    path: `/oneaster/v1/teams/${teamId}/keys`,
    method: 'POST',
    idempotencyKey: operationId,
    body: { name: 'Team integration', models: [], expires_at: '0' },
  });
});

test('a pending custom expiry from the old client cannot be replayed as a perpetual key', async () => {
  const request = vi.fn<ConsoleRequest>();
  const input = {
    kind: 'createKey',
    teamId,
    operationId,
    name: 'Custom expiry',
    models: ['gpt-luna'],
    expiresAt: '0',
  };
  expect(await writeTeam(request, input, 'repeat')).toEqual({
    ok: false,
    error: { kind: 'validation' },
    writeAttempted: false,
  });
  expect(request).not.toHaveBeenCalled();
});

test('the server rejects credential-like key names before forwarding the write', async () => {
  const request = vi.fn<ConsoleRequest>();
  const result = await writeTeam(request, {
    kind: 'createKey',
    teamId,
    operationId,
    name: 'sk-secret-example',
    models: [],
  });
  expect(result).toEqual({ ok: false, error: { kind: 'business' }, writeAttempted: false });
  expect(request).not.toHaveBeenCalled();
});

test('leaves URL-style model identifiers to the gateway to validate', async () => {
  const failure = { ok: false, error: { kind: 'business', httpStatus: 400 } } as const;
  const request = vi.fn<ConsoleRequest>().mockResolvedValue(failure);
  const models = ['https://example.test/model'];
  const result = await writeTeam(request, {
    kind: 'createKey',
    teamId,
    operationId,
    name: 'Team integration',
    models,
  });
  expect(result).toEqual(failure);
  expect(request).toHaveBeenCalledExactlyOnceWith({
    path: `/oneaster/v1/teams/${teamId}/keys`,
    method: 'POST',
    idempotencyKey: operationId,
    body: { name: 'Team integration', models: ['https://example.test/model'] },
  });
});

test('checks an unknown key creation by operation UUID without a second write or exposing a secret', async () => {
  const key = {
    key_id: keyId,
    team_id: teamId,
    member_id: memberId,
    login_user_id: '42',
    name: 'CI',
    models: ['gpt-luna'],
    expires_at: '1797000000',
    status: 'active',
    version: '1',
  };
  const input = {
    kind: 'createKey',
    teamId,
    operationId,
    name: 'CI',
    models: ['gpt-luna'],
    expiresAt: '1797000000',
  };
  const request = vi
    .fn<ConsoleRequest>()
    .mockResolvedValueOnce({ ok: false, error: { kind: 'timeout' } })
    .mockResolvedValueOnce({
      ok: true,
      data: { operation_id: operationId, kind: 'create', reused: true, key },
    })
    .mockResolvedValueOnce({
      ok: true,
      data: {
        operation_id: operationId,
        kind: 'create',
        reused: true,
        key,
        secret: `oatk_${keyId}_${'a'.repeat(43)}`,
      },
    });
  expect(await writeTeam(request, input)).toEqual({ ok: false, error: { kind: 'timeout' } });
  expect(await writeTeam(request, input, 'check')).toEqual({
    ok: true,
    data: { operationId, teamId, resourceId: keyId },
  });
  expect(request.mock.calls.map(([call]: [ConsoleRequestInput]) => call.method ?? 'GET')).toEqual([
    'POST',
    'GET',
  ]);
  expect(request).toHaveBeenLastCalledWith({
    path: `/oneaster/v1/teams/key-operations/${operationId}`,
  });
  expect(await writeTeam(request, input, 'check')).toEqual({
    ok: false,
    error: { kind: 'invalid-response' },
  });
});

test.each([
  { fields: { display_name: '林安' }, expected: '林安' },
  { fields: { display_name: null }, expected: null },
  { fields: { display_name: '  ' }, expected: null },
])(
  'member list does not drop usable names or reject unavailable names: $fields',
  async ({ fields, expected }) => {
    const request = vi.fn<ConsoleRequest>().mockResolvedValue({
      ok: true,
      data: {
        team_id: teamId,
        page: 1,
        page_size: 20,
        has_more: false,
        items: [
          {
            member_id: memberId,
            role: 'team_member',
            status: 'active',
            version: '1',
            account_provisioned: true,
            available_quota: '320000',
            used_quota: '10000',
            ...fields,
          },
        ],
      },
    });
    expect(await readTeam(request, 'members', { teamId, page: 1 })).toMatchObject({
      ok: true,
      data: { items: [{ member_id: memberId, display_name: expected }] },
    });
  },
);

test('retains null for an unprovisioned member and rejects snapshots for a different team', async () => {
  const request = vi.fn<ConsoleRequest>().mockResolvedValue({
    ok: true,
    data: {
      team_id: teamId,
      page: 1,
      page_size: 20,
      has_more: false,
      items: [
        {
          member_id: memberId,
          role: 'team_member',
          status: 'provisioning',
          version: '9223372036854775807',
          account_provisioned: false,
          available_quota: null,
          used_quota: null,
        },
      ],
    },
  });
  expect(await readTeam(request, 'members', { teamId, page: 1 })).toMatchObject({
    ok: true,
    data: { items: [{ available_quota: null, used_quota: null, version: '9223372036854775807' }] },
  });
  expect(await readTeam(request, 'members', { teamId: secondTeamId, page: 1 })).toEqual({
    ok: false,
    error: { kind: 'invalid-response' },
  });
});

test('validates the usage time bounds and the settlement source before displaying totals', async () => {
  const start = '1795000000';
  const end = String(Number(start) + 31 * 86400);
  const query = new URLSearchParams({ teamId, start, end });
  expect(teamReadParameters('usage', query)).toEqual({
    kind: 'usage',
    input: { teamId, start, end },
  });
  query.set('end', String(Number(end) + 1));
  expect(teamReadParameters('usage', query)).toBeNull();
  const request = vi.fn<ConsoleRequest>().mockResolvedValue({
    ok: true,
    data: {
      schema_version: '1',
      scope: 'enterprise',
      view: 'overview',
      has_records: false,
      capabilities: { views: ['overview'], time_series: false },
      series: null,
      team_id: teamId,
      team_status: 'active',
      team_version: '1',
      start_timestamp: start,
      end_timestamp: end,
      quota_per_usd: '1000000',
      source: {
        name: 'enterprise_settlement_receipts',
        ledger: true,
        refunds_included: true,
        completeness: 'successful_dispatch_results_only',
      },
      summary: { record_count: '0', charged_quota: '0', input_tokens: '0', output_tokens: '0' },
      by_model: [],
      by_member: [],
    },
  });
  expect(await readTeam(request, 'usage', { teamId, start, end })).toEqual({
    ok: false,
    error: { kind: 'invalid-response' },
  });
});

test('enterprise trend reads sparse daily buckets once and clips a partial bucket to the active window', async () => {
  const start = '1795219201';
  const end = '1795478400';
  const params = new URLSearchParams({ teamId, start, end });
  expect(teamReadParameters('usageTrend', params)).toEqual({
    kind: 'usageTrend',
    input: { teamId, start, end },
  });
  params.set('tzOffset', '-480');
  expect(teamReadParameters('usageTrend', params)).toBeNull();

  const metrics = {
    record_count: '3',
    charged_quota: '42000',
    input_tokens: '8',
    output_tokens: '2',
  };
  const request = vi.fn<ConsoleRequest>().mockResolvedValue({
    ok: true,
    data: {
      schema_version: '1',
      scope: 'enterprise',
      view: 'trends',
      team_id: teamId,
      start_timestamp: start,
      end_timestamp: end,
      interval: 'day',
      timezone: 'UTC',
      timestamp_basis: 'settlement_created_at',
      quota_per_usd: '1000000',
      has_records: true,
      capabilities: { views: ['overview', 'trends'], time_series: true },
      summary: {
        record_count: '6',
        charged_quota: '84000',
        input_tokens: '16',
        output_tokens: '4',
      },
      series: [
        { bucket_start: 1795219200, ...metrics },
        { bucket_start: 1795392000, ...metrics },
      ],
    },
  });

  expect(await readTeam(request, 'usageTrend', { teamId, start, end })).toMatchObject({
    ok: true,
    data: {
      granularity: 'day',
      summary: { record_count: '6' },
      series: [
        { start_timestamp: start, end_timestamp: '1795305600', ...metrics },
        { start_timestamp: '1795392000', end_timestamp: end, ...metrics },
      ],
    },
  });
  expect(request).toHaveBeenCalledExactlyOnceWith({
    path: `/oneaster/v1/teams/${teamId}/dashboard`,
    query: {
      view: 'trends',
      start_timestamp: start,
      end_timestamp: end,
      interval: 'day',
      timezone: 'UTC',
    },
  });

  request.mockResolvedValue({ ok: false, error: { kind: 'rate-limited', retryAfterSeconds: 5 } });
  expect(await readTeam(request, 'usageTrend', { teamId, start, end })).toEqual({
    ok: false,
    error: { kind: 'rate-limited', retryAfterSeconds: 5 },
  });
});
