import { GatewayError } from "@gateway/contracts";
import type { SQL } from "bun";
import { TS_ISO_FMT } from "../http.ts";

export type HealthWindow = "15m" | "1h" | "6h" | "24h" | "7d";
export type HealthGranularity = "minute" | "hour" | "day";
export type HealthStatusSlotState = "empty" | "ok" | "degraded" | "outage";

export type HealthStatusSlot = {
  readonly bucket_start: string;
  readonly bucket_end: string;
  readonly attempts: number;
  readonly complete_deliveries: number;
  readonly channel_failures: number;
  readonly rate_limited_429: number;
  readonly complete_rate: number | null;
  readonly status: HealthStatusSlotState;
};

export type FailureBreakdown = {
  rate_limited_429: number;
  upstream_5xx: number;
  timeout: number;
  connect_error: number;
  auth_error: number;
  stream_interrupted: number;
  client_error: number;
  other_error: number;
};

export type WindowSpec = {
  readonly windowMs: number;
  readonly slotCount: number;
  readonly slotMs: number;
};

export type SlotAccumulator = {
  settled: number;
  failures: number;
  rateLimited429: number;
};

export const WINDOW_SPECS: Readonly<Record<HealthWindow, WindowSpec>> = {
  "15m": { windowMs: 15 * 60_000, slotCount: 30, slotMs: 30_000 },
  "1h": { windowMs: 60 * 60_000, slotCount: 30, slotMs: 2 * 60_000 },
  "6h": { windowMs: 6 * 3_600_000, slotCount: 36, slotMs: 10 * 60_000 },
  "24h": { windowMs: 24 * 3_600_000, slotCount: 48, slotMs: 30 * 60_000 },
  "7d": { windowMs: 7 * 86_400_000, slotCount: 42, slotMs: 4 * 3_600_000 },
};

type TimeseriesChargeRow = {
  bucket: string;
  request_count: string;
  settled_count: string;
  error_count: string;
  unlogged_error_count?: string | undefined;
  unlogged_429_count?: string | undefined;
  avg_latency_ms: string | null;
  p50_latency_ms: string | null;
  p95_latency_ms: string | null;
  avg_ttft_ms: string | null;
  p50_ttft_ms: string | null;
  p95_ttft_ms: string | null;
  input_tokens: string;
  cache_read_tokens: string;
};

type TimeseriesFailRow = {
  bucket: string;
  channel_failures: string;
  rate_limited_429: string;
};

export function roundNullable(raw: string | null): number | null {
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

export function emptyFailureBreakdown(): FailureBreakdown {
  return {
    rate_limited_429: 0,
    upstream_5xx: 0,
    timeout: 0,
    connect_error: 0,
    auth_error: 0,
    stream_interrupted: 0,
    client_error: 0,
    other_error: 0,
  };
}

export function classifyFailureKind(
  httpStatus: number | null,
  retryKind: string | null,
  errorCode: string | null,
): keyof FailureBreakdown {
  const code = (errorCode ?? "").toLowerCase();
  const rk = (retryKind ?? "").toLowerCase();
  if (
    httpStatus === 429 ||
    rk === "rate_limit" ||
    code.includes("rate_limit") ||
    code.includes("429")
  ) {
    return "rate_limited_429";
  }
  if (httpStatus === 401 || httpStatus === 403 || rk === "auth_error" || code.includes("auth")) {
    return "auth_error";
  }
  if (httpStatus === 408 || httpStatus === 504 || code.includes("timeout")) {
    return "timeout";
  }
  if (
    rk === "network" ||
    code.includes("connect") ||
    code.includes("dns") ||
    code.includes("econn")
  ) {
    return "connect_error";
  }
  if (code.includes("stream") || code.includes("truncat") || code.includes("abort")) {
    return "stream_interrupted";
  }
  if ((httpStatus !== null && httpStatus >= 500) || rk === "upstream_5xx" || code.includes("5xx")) {
    return "upstream_5xx";
  }
  if (httpStatus !== null && httpStatus >= 400 && httpStatus < 500) {
    return "client_error";
  }
  return "other_error";
}

export function isChannelFailureKind(kind: keyof FailureBreakdown): boolean {
  return kind !== "client_error";
}

export function computeRate(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 10_000) / 10_000;
}

export function computeCacheHitRate(
  inputTokensRaw: string | undefined,
  cacheReadRaw: string | undefined,
): number | null {
  const input = BigInt(inputTokensRaw ?? "0");
  const cacheRead = BigInt(cacheReadRaw ?? "0");
  const denom = input + cacheRead;
  if (denom <= 0n) return null;
  const scaled = Number((cacheRead * 10_000n) / denom);
  return Math.round(scaled) / 10_000;
}

export function buildTimeline(
  slotMap: Map<number, SlotAccumulator> | undefined,
  windowStartMs: number,
  spec: WindowSpec,
): HealthStatusSlot[] {
  const out: HealthStatusSlot[] = [];
  for (let i = 0; i < spec.slotCount; i++) {
    const startMs = windowStartMs + i * spec.slotMs;
    const endMs = startMs + spec.slotMs;
    const acc = slotMap?.get(i);
    const settled = acc?.settled ?? 0;
    const failures = acc?.failures ?? 0;
    const rateLimited = acc?.rateLimited429 ?? 0;
    const attempts = settled + failures;
    const completeRate = computeRate(settled, attempts);
    let status: HealthStatusSlotState = "empty";
    if (attempts > 0) {
      if (completeRate !== null && completeRate < 0.7) {
        status = "outage";
      } else if (
        failures > 0 ||
        rateLimited > 0 ||
        (completeRate !== null && completeRate < 0.95)
      ) {
        status = "degraded";
      } else {
        status = "ok";
      }
    }
    out.push({
      bucket_start: new Date(startMs).toISOString(),
      bucket_end: new Date(endMs).toISOString(),
      attempts,
      complete_deliveries: settled,
      channel_failures: failures,
      rate_limited_429: rateLimited,
      complete_rate: completeRate,
      status,
    });
  }
  return out;
}

export function addSlotCounts(
  target: Map<number, SlotAccumulator>,
  slotIdx: number,
  settled: number,
  failures: number,
  rateLimited429: number,
): void {
  let acc = target.get(slotIdx);
  if (!acc) {
    acc = { settled: 0, failures: 0, rateLimited429: 0 };
    target.set(slotIdx, acc);
  }
  acc.settled += settled;
  acc.failures += failures;
  acc.rateLimited429 += rateLimited429;
}

export function addCurrencyAtoms(
  target: Record<string, string>,
  currency: string,
  deltaAtoms: string,
): void {
  const delta = BigInt(deltaAtoms);
  if (delta <= 0n) return;
  const cur = BigInt(target[currency] ?? "0");
  target[currency] = (cur + delta).toString();
}

export async function queryChannelHealthTimeseries(
  db: SQL,
  query: {
    readonly channel_id?: string | undefined;
    readonly model?: string | undefined;
    readonly window?: HealthWindow | undefined;
    readonly from?: string | undefined;
    readonly to?: string | undefined;
    readonly bucket?: HealthGranularity | undefined;
    readonly granularity?: HealthGranularity | undefined;
  },
) {
  const bucket: HealthGranularity =
    query.bucket ??
    query.granularity ??
    (query.window === "15m" || query.window === "1h" || query.window === "6h" ? "minute" : "hour");
  const nowMs = Date.now();
  const toIso = query.to ?? new Date(nowMs).toISOString();
  const defaultSpanMs = query.window
    ? WINDOW_SPECS[query.window].windowMs
    : bucket === "day"
      ? 30 * 86_400_000
      : bucket === "minute"
        ? 3_600_000
        : 24 * 3_600_000;
  const fromIso = query.from ?? new Date(Date.parse(toIso) - defaultSpanMs).toISOString();
  const fromMs = Date.parse(fromIso);
  const toMs = Date.parse(toIso);
  if (fromMs > toMs) {
    throw new GatewayError(400, "invalid_date_range", "from must not exceed to");
  }
  if (toMs - fromMs > 93 * 86_400_000) {
    throw new GatewayError(400, "invalid_date_range", "Date range cannot exceed 93 days");
  }

  const truncUnit = bucket === "day" ? "day" : bucket === "minute" ? "minute" : "hour";
  const filterChannelId = query.channel_id ?? null;
  const filterModel = query.model ?? null;

  const [chargeRows, failRows] = await Promise.all([
    db<TimeseriesChargeRow[]>`
      WITH logged_failures AS MATERIALIZED (
        SELECT DISTINCT
          l.request_id,
          (att->>'channel_id') AS channel_id
        FROM public.inference_request_logs l
        CROSS JOIN LATERAL jsonb_array_elements(l.attempts) AS att
        WHERE l.started_at >= ${fromIso}::timestamptz
          AND l.started_at <= ${toIso}::timestamptz
          AND (att->>'channel_id') IS NOT NULL
          AND (
            coalesce((att->>'status')::int, l.http_status) >= 400
            OR (
              coalesce((att->>'status')::int, 0) <= 0
              AND (
                att->>'retry_kind' IS NOT NULL
                OR coalesce(att->>'error_code', l.error_code) IS NOT NULL
              )
            )
          )
          AND (${filterChannelId}::uuid IS NULL OR (att->>'channel_id') = ${filterChannelId}::text)
          AND (${filterModel}::text IS NULL OR l.model_public_id = ${filterModel}::text)
      )
      SELECT
        to_char(date_trunc(${truncUnit}, uc.created_at AT TIME ZONE 'UTC'), ${TS_ISO_FMT}) AS bucket,
        count(*)::text AS request_count,
        count(*) FILTER (WHERE uc.status = 'SETTLED')::text AS settled_count,
        count(*) FILTER (WHERE uc.status = 'ERROR')::text AS error_count,
        count(*) FILTER (WHERE uc.status = 'ERROR' AND lf.request_id IS NULL)::text AS unlogged_error_count,
        count(*) FILTER (
          WHERE uc.status = 'ERROR'
            AND lf.request_id IS NULL
            AND lower(coalesce(uc.error_code, '')) ~ '(rate_limit|429)'
        )::text AS unlogged_429_count,
        avg(uc.latency_ms)::text AS avg_latency_ms,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY uc.latency_ms)::text AS p50_latency_ms,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY uc.latency_ms)::text AS p95_latency_ms,
        avg(uc.ttft_ms) FILTER (WHERE uc.ttft_ms IS NOT NULL)::text AS avg_ttft_ms,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY uc.ttft_ms) FILTER (WHERE uc.ttft_ms IS NOT NULL)::text AS p50_ttft_ms,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY uc.ttft_ms) FILTER (WHERE uc.ttft_ms IS NOT NULL)::text AS p95_ttft_ms,
        coalesce(sum(uc.input_tokens), 0)::text AS input_tokens,
        coalesce(sum(uc.cache_read_tokens), 0)::text AS cache_read_tokens
      FROM public.usage_charges uc
      LEFT JOIN public.models m ON m.id = uc.model_id
      LEFT JOIN logged_failures lf
        ON uc.status = 'ERROR'
       AND lf.request_id = uc.request_id
       AND lf.channel_id = uc.channel_id::text
      WHERE uc.channel_id IS NOT NULL
        AND uc.created_at >= ${fromIso}::timestamptz
        AND uc.created_at <= ${toIso}::timestamptz
        AND (${filterChannelId}::uuid IS NULL OR uc.channel_id = ${filterChannelId}::uuid)
        AND (${filterModel}::text IS NULL OR m.public_id = ${filterModel}::text)
      GROUP BY 1
      ORDER BY 1 ASC
    `,
    db<TimeseriesFailRow[]>`
      SELECT
        to_char(date_trunc(${truncUnit}, l.started_at AT TIME ZONE 'UTC'), ${TS_ISO_FMT}) AS bucket,
        count(*) FILTER (
          WHERE coalesce((att->>'status')::int, l.http_status) >= 500
             OR coalesce((att->>'status')::int, l.http_status) < 400
             OR coalesce((att->>'status')::int, l.http_status) IN (401, 403, 408, 429)
             OR lower(coalesce(att->>'retry_kind', '')) IN ('rate_limit', 'auth_error', 'network', 'upstream_5xx')
             OR lower(coalesce(att->>'error_code', l.error_code, '')) ~ '(rate_limit|429|auth|timeout|connect|dns|econn|stream|truncat|abort|5xx)'
        )::text AS channel_failures,
        count(*) FILTER (
          WHERE coalesce((att->>'status')::int, l.http_status) = 429
             OR lower(coalesce(att->>'retry_kind', '')) = 'rate_limit'
             OR lower(coalesce(att->>'error_code', l.error_code, '')) ~ '(rate_limit|429)'
        )::text AS rate_limited_429
      FROM public.inference_request_logs l
      CROSS JOIN LATERAL jsonb_array_elements(l.attempts) AS att
      WHERE l.started_at >= ${fromIso}::timestamptz
        AND l.started_at <= ${toIso}::timestamptz
        AND (att->>'channel_id') IS NOT NULL
        AND (
          coalesce((att->>'status')::int, l.http_status) >= 400
          OR (
            coalesce((att->>'status')::int, 0) <= 0
            AND (
              att->>'retry_kind' IS NOT NULL
              OR coalesce(att->>'error_code', l.error_code) IS NOT NULL
            )
          )
        )
        AND (${filterChannelId}::uuid IS NULL OR (att->>'channel_id') = ${filterChannelId}::text)
        AND (${filterModel}::text IS NULL OR l.model_public_id = ${filterModel}::text)
      GROUP BY 1
      ORDER BY 1 ASC
    `,
  ]);

  const bucketSet = new Set<string>();
  const chargeByBucket = new Map(chargeRows.map((r) => [r.bucket, r]));
  const failByBucket = new Map(failRows.map((r) => [r.bucket, r]));
  for (const r of chargeRows) bucketSet.add(r.bucket);
  for (const r of failRows) bucketSet.add(r.bucket);

  const items = [...bucketSet].sort().map((b) => {
    const cr = chargeByBucket.get(b);
    const fr = failByBucket.get(b);
    const reqCount = Number(cr?.request_count ?? "0");
    const settled = Number(cr?.settled_count ?? "0");
    const chargeErrs = Number(cr?.error_count ?? "0");
    const unloggedChargeErrs = Number(cr?.unlogged_error_count ?? cr?.error_count ?? "0");
    const unlogged429 = Number(cr?.unlogged_429_count ?? "0");
    const logFails = Number(fr?.channel_failures ?? "0");
    const rate429 = Number(fr?.rate_limited_429 ?? "0") + unlogged429;
    const totalFailures = unloggedChargeErrs + logFails;
    const attemptsTotal = settled + totalFailures;
    return {
      bucket: b,
      request_count: reqCount,
      error_count: chargeErrs,
      error_rate:
        attemptsTotal > 0 ? Math.round((totalFailures / attemptsTotal) * 10_000) / 10_000 : 0,
      attempts_total: attemptsTotal,
      complete_deliveries: settled,
      channel_failures_total: totalFailures,
      rate_limited_429: rate429,
      complete_rate: computeRate(settled, attemptsTotal),
      avg_latency_ms: roundNullable(cr?.avg_latency_ms ?? null),
      p50_latency_ms: roundNullable(cr?.p50_latency_ms ?? null),
      p95_latency_ms: roundNullable(cr?.p95_latency_ms ?? null),
      avg_ttft_ms: roundNullable(cr?.avg_ttft_ms ?? null),
      p50_ttft_ms: roundNullable(cr?.p50_ttft_ms ?? null),
      p95_ttft_ms: roundNullable(cr?.p95_ttft_ms ?? null),
      cache_hit_rate: computeCacheHitRate(cr?.input_tokens, cr?.cache_read_tokens),
    };
  });

  return {
    channel_id: query.channel_id ?? null,
    from: fromIso,
    to: toIso,
    bucket,
    granularity: bucket,
    items,
  };
}
