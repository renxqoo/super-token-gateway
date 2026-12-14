import type { TeamData } from './team-contract';
import { localDayStart, type TeamUsageWithRecording } from './team-usage-buckets';

type MemberRequests = TeamData<'memberRequests'>;
export type MemberRequest = MemberRequests['items'][number];
export type MemberRequestOutcome = 'completed' | 'pending' | 'unsuccessful';

interface Totals {
  requests: bigint;
  charge: bigint;
  input: bigint;
  output: bigint;
  recording: NonNullable<TeamUsageWithRecording['recording']>;
}

function emptyTotals(): Totals {
  return {
    requests: 0n,
    charge: 0n,
    input: 0n,
    output: 0n,
    recording: { charge: true, input: true, output: true },
  };
}

function countRequest(total: Totals, request: MemberRequest) {
  total.requests += 1n;
  total.charge += BigInt(request.charged_quota ?? '0');
  total.input += BigInt(request.input_tokens ?? '0');
  total.output += BigInt(request.output_tokens ?? '0');
  total.recording.charge &&= request.charged_quota !== null;
  total.recording.input &&= request.input_tokens !== null;
  total.recording.output &&= request.output_tokens !== null;
}

function metrics(total: Totals) {
  return {
    record_count: String(total.requests),
    charged_quota: String(total.charge),
    input_tokens: String(total.input),
    output_tokens: String(total.output),
    recording: total.recording,
  };
}

export const memberRequestOutcomes = {
  reserved: 'pending',
  dispatched: 'pending',
  succeeded: 'completed',
  settled: 'completed',
  rejected: 'unsuccessful',
  released: 'unsuccessful',
} satisfies Record<MemberRequest['state'], MemberRequestOutcome>;

function requestSecond(request: MemberRequest) {
  return Math.floor(Date.parse(request.created_at) / 1000);
}

function memberRequestSeries(data: MemberRequests, byDay: ReadonlyMap<number, Totals>) {
  const start = Number(data.start_timestamp);
  const end = Number(data.end_timestamp);
  const oldest = data.items.at(-1);
  const coveredStart = data.has_more && oldest ? requestSecond(oldest) : start;
  const series = [];
  if (oldest) {
    for (let day = localDayStart(coveredStart); day < end;) {
      const next = localDayStart(day, 1);
      series.push({
        start_timestamp: String(Math.max(day, start)),
        end_timestamp: String(Math.min(next, end)),
        ...metrics(byDay.get(day) ?? emptyTotals()),
      });
      day = next;
    }
  }
  return series;
}

export function summarizeMemberRequests(data: MemberRequests) {
  const total = emptyTotals();
  const byDay = new Map<number, Totals>();
  const byModel = new Map<string | null, Totals>();
  const outcomes: Record<MemberRequestOutcome, number> = {
    completed: 0,
    pending: 0,
    unsuccessful: 0,
  };
  let missingCharges = 0;
  let missingTokens = 0;

  for (const request of data.items) {
    const day = localDayStart(requestSecond(request));
    const daily = byDay.get(day) ?? emptyTotals();
    const model = byModel.get(request.model) ?? emptyTotals();
    countRequest(total, request);
    countRequest(daily, request);
    countRequest(model, request);
    byDay.set(day, daily);
    byModel.set(request.model, model);
    outcomes[memberRequestOutcomes[request.state]] += 1;
    if (request.charged_quota === null) missingCharges += 1;
    if (request.input_tokens === null || request.output_tokens === null) missingTokens += 1;
  }

  return {
    summary: metrics(total),
    outcomes,
    missingCharges,
    missingTokens,
    modelCount: byModel.size - Number(byModel.has(null)),
    byModel: Array.from(byModel, ([model, totals]) => ({ model, ...metrics(totals) })),
    series: memberRequestSeries(data, byDay),
  };
}
