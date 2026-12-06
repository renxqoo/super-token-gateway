const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const MAX_DENSE_HOURS = 168;
const MAX_EMPTY_DAYS = 90;

export function dailyUsageBuckets<T extends { bucket: string }>(items: readonly T[]) {
  const grouped = new Map<number, T[]>();
  let earliest = Infinity;
  let latest = -Infinity;
  for (const item of items) {
    const timestamp = Date.parse(`${item.bucket.slice(0, 10)}T00:00:00Z`);
    if (!Number.isFinite(timestamp)) continue;
    earliest = Math.min(earliest, timestamp);
    latest = Math.max(latest, timestamp);
    const entries = grouped.get(timestamp);
    if (entries) entries.push(item);
    else grouped.set(timestamp, [item]);
  }
  if (grouped.size === 0) return [];

  const start = Math.min(earliest, latest - 6 * DAY_MS);
  const days = (latest - start) / DAY_MS;
  const steps = Math.min(days, MAX_EMPTY_DAYS);
  for (let index = 0; index < steps; index++) {
    const day = start + Math.floor((index * days) / steps) * DAY_MS;
    if (!grouped.has(day)) grouped.set(day, []);
  }
  return [...grouped]
    .sort(([left], [right]) => left - right)
    .map(([day, entries]) => ({ bucket: new Date(day).toISOString().slice(0, 10), entries }));
}

export function hourlyUsageBuckets<T extends { bucket: string }>(items: readonly T[]) {
  const grouped = new Map<number, T[]>();
  let earliest = Infinity;
  let latest = -Infinity;
  for (const item of items) {
    const timestamp = Date.parse(item.bucket);
    if (!Number.isFinite(timestamp)) continue;
    earliest = Math.min(earliest, timestamp);
    latest = Math.max(latest, timestamp);
    const entries = grouped.get(timestamp);
    if (entries) entries.push(item);
    else grouped.set(timestamp, [item]);
  }
  if (grouped.size === 0) return { buckets: [], singleLocalDay: false };

  const midnight = new Date(earliest);
  midnight.setHours(0, 0, 0, 0);
  const nextMidnight = new Date(midnight);
  nextMidnight.setDate(nextMidnight.getDate() + 1);
  const singleLocalDay = latest < nextMidnight.getTime();
  const end = singleLocalDay ? nextMidnight.getTime() - 1 : latest;
  const lastHour = Math.floor(end / HOUR_MS) * HOUR_MS;
  const start = midnight.getTime();
  const firstHour = Math.ceil(start / HOUR_MS) * HOUR_MS;

  if (start < firstHour && !grouped.has(start)) grouped.set(start, []);
  if (lastHour - firstHour <= MAX_DENSE_HOURS * HOUR_MS) {
    for (let timestamp = firstHour; timestamp <= lastHour; timestamp += HOUR_MS) {
      if (!grouped.has(timestamp)) grouped.set(timestamp, []);
    }
  } else {
    if (!grouped.has(firstHour)) grouped.set(firstHour, []);
    const timestamps = [...grouped.keys()].sort((left, right) => left - right);
    for (let index = 1; index < timestamps.length; index++) {
      const previous = timestamps[index - 1]!;
      const next = timestamps[index]!;
      const after = (Math.floor(previous / HOUR_MS) + 1) * HOUR_MS;
      const before = (Math.ceil(next / HOUR_MS) - 1) * HOUR_MS;
      if (after < next) {
        grouped.set(after, []);
        grouped.set(before, []);
      }
    }
  }

  const buckets = [...grouped]
    .filter(([timestamp]) => timestamp >= start && timestamp <= end)
    .sort(([left], [right]) => left - right)
    .map(([timestamp, entries]) => ({ bucket: new Date(timestamp).toISOString(), entries }));
  return { buckets, singleLocalDay };
}

export function usageBucketLayout(items: readonly { bucket: string }[], maxLabels: number) {
  const times = items.map(({ bucket }) => Date.parse(bucket));
  const first = times[0] ?? NaN;
  const span = (times.at(-1) ?? NaN) - first;
  const positions = times.map((time, index) =>
    span > 0 && Number.isFinite(time)
      ? (time - first) / span
      : times.length > 1
        ? index / (times.length - 1)
        : 0.5,
  );
  const labelSpacing = 1 / Math.max(1, maxLabels - 1);
  let previousLabel = -labelSpacing;
  return positions.map((position, index) => {
    const previous = positions[index - 1];
    const next = positions[index + 1];
    const showLabel =
      previous === undefined ||
      next === undefined ||
      (position - previousLabel >= labelSpacing && 1 - position >= labelSpacing / 2);
    if (showLabel) previousLabel = position;
    return {
      position,
      left: previous === undefined ? 0 : (previous + position) / 2,
      right: next === undefined ? 1 : (position + next) / 2,
      showLabel,
    };
  });
}

type UsageTokenCounts = {
  input_tokens: number | string;
  output_tokens: number | string;
  cached_input_tokens: number | string;
  cache_write_tokens?: number | string;
  reasoning_tokens: number | string;
};

export function sumUsageTokenCounts(left: UsageTokenCounts, right: UsageTokenCounts) {
  return {
    input_tokens: (BigInt(left.input_tokens) + BigInt(right.input_tokens)).toString(),
    output_tokens: (BigInt(left.output_tokens) + BigInt(right.output_tokens)).toString(),
    cache_write_tokens: (
      BigInt(left.cache_write_tokens ?? 0) + BigInt(right.cache_write_tokens ?? 0)
    ).toString(),
    cached_input_tokens: (
      BigInt(left.cached_input_tokens) + BigInt(right.cached_input_tokens)
    ).toString(),
    reasoning_tokens: (BigInt(left.reasoning_tokens) + BigInt(right.reasoning_tokens)).toString(),
  };
}

export function totalUsageTokens(point: UsageTokenCounts): bigint {
  return (
    BigInt(point.input_tokens) +
    BigInt(point.cached_input_tokens) +
    BigInt(point.cache_write_tokens ?? 0) +
    BigInt(point.output_tokens)
  );
}
