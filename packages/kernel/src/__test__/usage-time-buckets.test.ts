import { expect, test } from "bun:test";
import { dailyUsageBuckets, hourlyUsageBuckets, usageBucketLayout } from "../index.ts";

test.each([0, 6, 7, 89, 90, 91, 366, 1000])(
  "property: a %i-day history preserves all recorded entries while bounding empty days",
  (span) => {
    const last = new Date(Date.UTC(2024, 0, span + 1)).toISOString().slice(0, 10);
    const items = [
      { bucket: last, requests: 23 },
      { bucket: "2024-01-01T17:12:00Z", requests: 11 },
      { bucket: "2024-01-01", requests: 7 },
    ];
    const buckets = dailyUsageBuckets(items);
    expect(buckets.at(-1)?.bucket).toBe(last);
    expect(buckets.filter(({ entries }) => entries.length).map(({ bucket }) => bucket)).toEqual(
      span === 0 ? ["2024-01-01"] : ["2024-01-01", last],
    );
    expect(
      buckets.find(({ bucket }) => bucket === "2024-01-01")?.entries.map((i) => i.requests),
    ).toEqual(span === 0 ? [23, 11, 7] : [11, 7]);
    expect(buckets.filter(({ entries }) => !entries.length).length).toBeLessThanOrEqual(90);
    expect(buckets.map(({ bucket }) => bucket)).toEqual(
      [...new Set(buckets.map(({ bucket }) => bucket))].sort(),
    );
    expect(
      buckets.reduce(
        (sum, { entries }) => sum + entries.reduce((day, i) => day + i.requests, 0),
        0,
      ),
    ).toBe(41);
  },
);

test("symptom: a chart wider than seven days discards valid hourly usage that its total still includes", () => {
  const hour = 3_600_000;
  const origin = Date.UTC(2026, 2, 1, 8);
  for (const span of [167, 168, 169, 744, 2160]) {
    const first = { bucket: new Date(origin).toISOString(), requests: 121 };
    const middle = { bucket: new Date(origin + 48 * hour).toISOString(), requests: 3 };
    const last = { bucket: new Date(origin + span * hour).toISOString(), requests: 17 };
    for (const items of [
      [first, middle, last],
      [last, first, middle],
    ]) {
      const { buckets } = hourlyUsageBuckets(items);
      expect(buckets.flatMap(({ entries }) => entries)).toEqual([first, middle, last]);
      const layout = usageBucketLayout(buckets, 8);
      const [firstX, middleX, lastX] = buckets.flatMap(({ entries }, index) =>
        entries.length ? [layout[index]!.position] : [],
      );
      expect((middleX! - firstX!) / (lastX! - firstX!)).toBeCloseTo(48 / span, 12);
      expect(layout[0]!.left).toBe(0);
      expect(layout.at(-1)!.right).toBe(1);
      for (const [index, { position, left, right }] of layout.entries()) {
        expect(left).toBe(layout[index - 1]?.right ?? 0);
        expect(position).toBeGreaterThanOrEqual(left);
        expect(position).toBeLessThanOrEqual(right);
      }
      for (const instant of [origin + hour, origin + (span - 1) * hour]) {
        expect(buckets.find(({ bucket }) => Date.parse(bucket) === instant)?.entries).toEqual([]);
      }
    }
  }
});

test.each([
  {
    zone: "Asia/Kolkata",
    midnight: "2026-12-06T18:30:00.000Z",
    first: "2026-12-06T19:00:00.000Z",
    last: "2026-12-07T18:00:00.000Z",
    wholeHours: 24,
  },
  {
    zone: "Australia/Lord_Howe",
    midnight: "2026-10-03T13:30:00.000Z",
    first: "2026-10-03T14:00:00.000Z",
    last: "2026-10-04T12:00:00.000Z",
    wholeHours: 23,
  },
  {
    zone: "Pacific/Chatham",
    midnight: "2026-12-06T10:15:00.000Z",
    first: "2026-12-06T11:00:00.000Z",
    last: "2026-12-07T10:00:00.000Z",
    wholeHours: 24,
  },
])("property: $zone retains hourly UTC data and the partial local midnight bucket", (sample) => {
  const previous = process.env.TZ;
  process.env.TZ = sample.zone;
  try {
    const first = { bucket: sample.first, requests: 7 };
    const last = { bucket: sample.last, requests: 11 };
    const { buckets, singleLocalDay } = hourlyUsageBuckets([last, first]);
    expect(singleLocalDay).toBe(true);
    expect(buckets).toHaveLength(sample.wholeHours + 1);
    expect(buckets[0]).toEqual({ bucket: sample.midnight, entries: [] });
    expect(buckets[1]).toEqual({ bucket: sample.first, entries: [first] });
    expect(buckets.at(-1)).toEqual({ bucket: sample.last, entries: [last] });
    expect(buckets.flatMap(({ entries }) => entries)).toEqual([first, last]);
    const localClock = new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    expect(localClock.format(new Date(buckets[0]!.bucket))).toBe("00:00");
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});
