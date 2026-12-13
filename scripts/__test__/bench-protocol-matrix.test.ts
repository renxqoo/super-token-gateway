import { test, expect } from "bun:test";
import { protocolSample } from "../bench-protocol-matrix.ts";

test.each([
  { probe: true, start: 0, count: 576 },
  { probe: false, start: 0, count: 320000 },
  { probe: false, start: 22517, count: 320000 },
])(
  "hot accounts exercise only two protocol routes (probe=$probe, start=$start)",
  ({ probe, start, count }) => {
    const paths = ["chat", "messages", "responses", "gemini"];
    const expected = new Set<string>();
    for (const from of paths)
      for (const to of paths)
        for (const stream of [true, false])
          for (let p = 0; p < 6; p++) expected.add([from, to, p, stream].join("/"));
    const groups = [new Set<string>(), new Set<string>(), new Set<string>()];
    const users = new Set<number>();
    let hot = 0;
    let streams = 0;
    for (let n = start; n < start + count; n++) {
      const { user, client, up, p, stream } = protocolSample(n, probe);
      const index = user < 100000 ? 0 : user - 99999;
      groups[index]!.add([client, up, p, stream].join("/"));
      if (index === 0) users.add(user);
      else hot++;
      if (stream) streams++;
    }
    for (const [index, group] of groups.entries())
      expect(group, "account group " + index).toEqual(expected);
    expect(hot).toBe(probe ? 384 : count / 8);
    expect(users.size).toBe(probe ? 192 : 100000);
    expect(Math.abs(streams / count - (probe ? 0.5 : 0.7))).toBeLessThan(0.001);
  },
);

test("ordinary accounts stay on one route across successive workload cycles", () => {
  const last = new Map<number, string>();
  let rotated = 0;
  for (let i = 0; i < 240000; i++) {
    const { user, client, up } = protocolSample(i, false);
    if (user >= 100000) continue;
    const route = client + "/" + up;
    if (last.has(user)) {
      if (last.get(user) === route)
        throw new Error("Repeated route for user " + user + " at request " + i);
      rotated++;
    }
    last.set(user, route);
  }
  expect(rotated).toBe(110000);
});
