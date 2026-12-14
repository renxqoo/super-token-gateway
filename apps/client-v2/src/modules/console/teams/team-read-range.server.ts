import 'server-only';
import { z } from 'zod';
import { teamMemberRequestsPageSize, type TeamRead, type TeamReadInput } from './team-contract';

const maxUsageSeconds = 31 * 86400;
const modelQuery = z
  .string()
  .trim()
  .min(1)
  .refine(
    (value) =>
      new TextEncoder().encode(value).length <= 200 && !/[\p{Cc}\p{Cs}\uFFFD]/u.test(value),
  );

function readTeamRange(params: URLSearchParams) {
  const start = params.get('start') ?? '';
  const end = params.get('end') ?? '';
  if (![start, end].every((value) => /^[1-9]\d{0,11}$/.test(value))) return null;
  const duration = Number(end) - Number(start);
  if (duration <= 0 || duration > maxUsageSeconds || Number(end) > 253402300799) return null;
  if (!params.has('model')) return { start, end };
  const model = modelQuery.safeParse(params.get('model'));
  return model.success ? { start, end, model: model.data } : null;
}

function positivePageValue(raw: string, maximum: number) {
  return /^[1-9]\d{0,4}$/.test(raw) && Number(raw) <= maximum ? Number(raw) : null;
}

export function readTeamQuery(
  kind: TeamRead,
  params: URLSearchParams,
  paged: boolean,
): TeamReadInput | null {
  if (kind === 'usage' || kind === 'usageTrend') return readTeamRange(params);
  if (!paged) return {};
  const page = positivePageValue(params.get('page') ?? '1', 10000);
  if (page === null) return null;
  if (kind !== 'memberRequests') return { page };
  const size = positivePageValue(
    params.get('size') ?? String(teamMemberRequestsPageSize),
    teamMemberRequestsPageSize,
  );
  const range = readTeamRange(params);
  return size !== null && range ? { ...range, page, size } : null;
}

function validTime(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
  );
}

export function parseTeamUsageLocation(params: Record<string, string | string[] | undefined>) {
  const model = modelQuery.safeParse(params.model);
  const { from, to } = params;
  let range;
  if (validTime(from) && validTime(to)) {
    const start = Date.parse(from);
    const duration = Date.parse(to) - start;
    if (start >= 1000 && duration >= 1000 && duration <= maxUsageSeconds * 1000)
      range = { from, to };
  }
  return { model: model.success ? model.data : undefined, range };
}
