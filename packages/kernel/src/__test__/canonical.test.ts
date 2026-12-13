import { expect, test } from "bun:test";
import { canonical } from "../index.ts";

test("canonical JSON preserves nested key-order equivalence and distinguishes explicit scalar values from omission", () => {
  const model = { enabled: false, count: 0 };
  const ordered = canonical({ model, route: ["a", "b"], version: null });
  const entries = Object.entries({ model, route: ["a", "b"], version: null });
  for (const first of [0, 1, 2]) {
    const remaining = [0, 1, 2].filter((index) => index !== first);
    for (const rest of [remaining, remaining.toReversed()]) {
      for (const nested of [model, { count: 0, enabled: false }]) {
        const reordered = Object.fromEntries([first, ...rest].map((index) => entries[index]!));
        reordered.model = nested;
        expect(canonical(reordered)).toBe(ordered);
      }
    }
  }
  for (const distinct of [
    { model: { count: 0 }, route: ["a", "b"], version: null },
    { model: { enabled: false }, route: ["a", "b"], version: null },
    { model, route: ["a", "b"] },
    { model, route: ["b", "a"], version: null },
  ]) {
    expect(canonical(distinct)).not.toBe(ordered);
  }
});

test("canonical nested keys compare UTF-16 code units across BMP and supplementary characters", () => {
  const fields = [
    ["A", 1],
    ["\u{1F600}", 2],
    ["\uE000", 3],
  ] as const;
  for (const first of [0, 1, 2]) {
    const rest = [0, 1, 2].filter((index) => index !== first);
    for (const order of [rest, rest.toReversed()]) {
      const payload = Object.fromEntries([first, ...order].map((index) => fields[index]!));
      expect(canonical({ payload })).toBe('{"payload":{"A":1,"\u{1F600}":2,"\uE000":3}}');
    }
  }
});
