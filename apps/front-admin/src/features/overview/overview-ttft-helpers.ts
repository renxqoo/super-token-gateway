import { type ChannelHealthTimeseriesResponse } from '@/api/channel-health'

export type HourlyPulsePoint = {
  bucketMs: number
  label: string
  ttft: number | null
  errPct: number | null
  hasData: boolean
}

const HOUR_MS = 3_600_000

function floorUtcHour(ms: number): number {
  return Math.floor(ms / HOUR_MS) * HOUR_MS
}

export function fillHourlyPulseSeries(
  data: ChannelHealthTimeseriesResponse | undefined
): HourlyPulsePoint[] {
  const items = data?.items ?? []
  if (items.length === 0) return []

  const byHour = new Map<
    number,
    { ttft: number | null; errPct: number | null }
  >()
  let minItemHour = Number.POSITIVE_INFINITY
  let maxItemHour = Number.NEGATIVE_INFINITY

  for (const item of items) {
    const parsed = Date.parse(item.bucket)
    if (!Number.isFinite(parsed)) continue
    const hourMs = floorUtcHour(parsed)
    minItemHour = Math.min(minItemHour, hourMs)
    maxItemHour = Math.max(maxItemHour, hourMs)
    const ttft = item.p95_ttft_ms ?? item.avg_ttft_ms ?? null
    const errPct = item.request_count > 0 ? item.error_rate * 100 : null
    if (ttft !== null || errPct !== null) {
      byHour.set(hourMs, { ttft, errPct })
    }
  }

  if (!Number.isFinite(maxItemHour)) {
    return items.map((item, idx) => ({
      bucketMs: idx * HOUR_MS,
      label: item.bucket.slice(11, 16) || item.bucket.slice(5, 10),
      ttft: item.p95_ttft_ms ?? item.avg_ttft_ms ?? null,
      errPct: item.request_count > 0 ? item.error_rate * 100 : null,
      hasData: true,
    }))
  }

  const parsedTo = data?.to ? Date.parse(data.to) : Number.NaN
  const parsedFrom = data?.from ? Date.parse(data.from) : Number.NaN
  let endHourMs = Number.isFinite(parsedTo)
    ? Math.max(floorUtcHour(parsedTo), maxItemHour)
    : maxItemHour
  let startHourMs = Number.isFinite(parsedFrom)
    ? Math.min(floorUtcHour(parsedFrom), minItemHour)
    : endHourMs - 23 * HOUR_MS

  if (endHourMs - startHourMs < 23 * HOUR_MS) {
    startHourMs = endHourMs - 23 * HOUR_MS
  }
  const maxSpan = 47 * HOUR_MS
  if (endHourMs - startHourMs > maxSpan) {
    startHourMs = endHourMs - maxSpan
    endHourMs = Math.max(endHourMs, maxItemHour)
  }

  const result: HourlyPulsePoint[] = []
  for (let ts = startHourMs; ts <= endHourMs; ts += HOUR_MS) {
    const matched = byHour.get(ts)
    result.push({
      bucketMs: ts,
      label: new Date(ts).toISOString().slice(11, 16),
      ttft: matched?.ttft ?? null,
      errPct: matched?.errPct ?? null,
      hasData: Boolean(matched),
    })
  }
  return result
}

export function splitContiguousSegments<T>(
  points: readonly T[],
  getCoord: (item: T) => { x: number; y: number } | null
): { x: number; y: number }[][] {
  const segments: { x: number; y: number }[][] = []
  let current: { x: number; y: number }[] = []
  for (const item of points) {
    const coord = getCoord(item)
    if (coord) {
      current.push(coord)
    } else if (current.length > 0) {
      segments.push(current)
      current = []
    }
  }
  if (current.length > 0) segments.push(current)
  return segments
}

export function pickEvenTickIndices(length: number, targetTicks = 5): number[] {
  if (length <= 0) return []
  if (length <= targetTicks) return Array.from({ length }, (_, idx) => idx)
  const step = Math.max(1, Math.round((length - 1) / (targetTicks - 1)))
  const indices: number[] = []
  for (let idx = 0; idx < length - 1; idx += step) {
    indices.push(idx)
  }
  if (
    indices.length > 0 &&
    length - 1 - indices[indices.length - 1]! < step / 2
  ) {
    indices[indices.length - 1] = length - 1
  } else {
    indices.push(length - 1)
  }
  return indices
}
