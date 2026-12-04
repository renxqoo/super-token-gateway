const HOUR_MS = 3_600_000;
const MAX_SPAN_HOURS = 168;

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
  const start = Math.max(midnight.getTime(), lastHour - MAX_SPAN_HOURS * HOUR_MS);
  const firstHour = Math.ceil(start / HOUR_MS) * HOUR_MS;

  if (start < firstHour && !grouped.has(start)) grouped.set(start, []);
  for (let timestamp = firstHour; timestamp <= lastHour; timestamp += HOUR_MS) {
    if (!grouped.has(timestamp)) grouped.set(timestamp, []);
  }

  const buckets = [...grouped]
    .filter(([timestamp]) => timestamp >= start && timestamp <= end)
    .sort(([left], [right]) => left - right)
    .map(([timestamp, entries]) => ({ bucket: new Date(timestamp).toISOString(), entries }));
  return { buckets, singleLocalDay };
}
