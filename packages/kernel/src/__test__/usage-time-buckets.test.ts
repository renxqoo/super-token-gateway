import { expect, test } from "bun:test";
import { hourlyUsageBuckets, usageBucketLayout } from "../index.ts";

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
