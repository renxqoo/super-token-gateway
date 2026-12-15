import { afterEach, expect, test, vi } from 'vitest';
import type { TeamData } from '../team-contract';
import { summarizeMemberRequests, type MemberRequest } from '../team-member-activity';

afterEach(() => vi.unstubAllEnvs());

const teamId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const memberId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function request(state: MemberRequest['state'], day: number, fields: Partial<MemberRequest>) {
  return {
    request_id: `cccccccc-cccc-4ccc-8ccc-${String(day).padStart(12, '0')}`,
    team_id: teamId,
    member_id: memberId,
    key_id: null,
    model: null,
    state,
    reserved_quota: '20',
    charged_quota: null,
    input_tokens: null,
    output_tokens: null,
    created_at: `2026-11-0${day}T08:00:00.000Z`,
    dispatched_at: null,
    finalized_at: null,
    quota_per_usd: '1000000',
    ...fields,
  } satisfies MemberRequest;
}

function response(items: MemberRequest[], hasMore = false): TeamData<'memberRequests'> {
  return {
    team_id: teamId,
    member_id: memberId,
    quota_per_usd: '1000000',
    items,
    page: 1,
    page_size: 100,
    has_more: hasMore,
    start_timestamp: '1793491200',
    end_timestamp: '1793923200',
    timestamp_basis: 'request_created_at',
  };
}

test('partially recorded team requests cannot show a partial charge or token count as a complete total', () => {
  const data = response([
    request('succeeded', 5, {
      model: 'test/text',
      charged_quota: '9007199254740990',
      input_tokens: '4',
      output_tokens: '7',
    }),
    request('settled', 4, { model: 'test/video', charged_quota: '20' }),
    request('reserved', 3, { model: 'test/text' }),
    request('released', 2, { charged_quota: '0' }),
  ]);
  const result = summarizeMemberRequests(data);
  expect(result.summary).toEqual({
    record_count: '4',
    charged_quota: '9007199254741010',
    input_tokens: '4',
    output_tokens: '7',
    recording: { charge: false, input: false, output: false },
  });
  expect(result.outcomes).toEqual({ completed: 2, pending: 1, unsuccessful: 1 });
  expect(result.missingCharges).toBe(1);
  expect(result.missingTokens).toBe(3);
  expect(result.modelCount).toBe(2);
  expect(result.byModel).toContainEqual({
    model: 'test/text',
    record_count: '2',
    charged_quota: '9007199254740990',
    input_tokens: '4',
    output_tokens: '7',
    recording: { charge: false, input: false, output: false },
  });
});

test('a truncated record list preserves a gap before its oldest covered day', () => {
  vi.stubEnv('TZ', 'UTC');
  const rows = [request('dispatched', 5, {}), request('reserved', 4, {})];
  const complete = summarizeMemberRequests(response(rows));
  const limited = summarizeMemberRequests(response(rows, true));
  expect(complete.series.map((day) => day.record_count)).toEqual(['0', '0', '0', '1', '1']);
  expect(limited.series.map((day) => day.record_count)).toEqual(['1', '1']);
  expect(complete.series[0].recording).toEqual({ charge: true, input: true, output: true });
  expect(limited.series[0].recording).toEqual({ charge: false, input: false, output: false });
  expect(limited.summary.recording).toEqual({ charge: false, input: false, output: false });
});

test('member requests on opposite sides of local midnight stay on their own days during a 25-hour weekend', () => {
  vi.stubEnv('TZ', 'America/New_York');
  const data = response([
    request('settled', 2, { created_at: '2026-11-02T04:45:00Z' }),
    request('settled', 1, { created_at: '2026-11-01T04:00:00Z' }),
    request('settled', 1, { created_at: '2026-11-01T03:59:00Z' }),
  ]);
  const start = Date.parse('2026-11-01T03:30:00Z') / 1000;
  const midnight = Date.parse('2026-11-01T04:00:00Z') / 1000;
  const nextMidnight = Date.parse('2026-11-02T05:00:00Z') / 1000;
  const end = Date.parse('2026-11-02T05:30:00Z') / 1000;
  const result = summarizeMemberRequests({
    ...data,
    start_timestamp: String(start),
    end_timestamp: String(end),
  });
  expect(
    result.series.map((bucket) => [
      Number(bucket.start_timestamp),
      Number(bucket.end_timestamp),
      bucket.record_count,
    ]),
  ).toEqual([
    [start, midnight, '1'],
    [midnight, nextMidnight, '2'],
    [nextMidnight, end, '0'],
  ]);
});
