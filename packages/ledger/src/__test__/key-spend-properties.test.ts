import { expect, test } from "bun:test";
import {
  changeKeySpendWindow,
  countKeySpend,
  rolloverKeySpendInMemory,
  type KeySpendRow,
} from "../key-spend.ts";
import type { SpendLimitWindow } from "../types.ts";

const SEED = 20261130;
const ROUNDS = 300;
const STEPS = 120;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const WINDOWS = ["DAILY", "MONTHLY", "LIFETIME"] as const;

function makeRng(seed: number) {
  let state = seed >>> 0;
  return (low: number, high: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return low + Math.floor((state / 0x100000000) * (high - low + 1));
  };
}

function makeRow(window: SpendLimitWindow, createdAt: number): KeySpendRow {
  const counter = () => ({ start_ms: createdAt, spent_atoms: 0n });
  return {
    id: "key",
    billing_account_id: "account",
    spend_limit_atoms: 1000n,
    spend_limit_window: window,
    window_changed_at_ms: createdAt,
    current: counter(),
    monthly: counter(),
    lifetime: counter(),
    reserved_atoms: 7n,
    dirty: false,
  };
}

function periodStart(window: SpendLimitWindow, at: number): number {
  const iso = new Date(at).toISOString();
  if (window === "DAILY") return Date.parse(`${iso.slice(0, 10)}T00:00:00.000Z`);
  if (window === "MONTHLY") return Date.parse(`${iso.slice(0, 7)}-01T00:00:00.000Z`);
  return -Infinity;
}

test(`property: any sequence of window changes, rollovers, resets and corrections matches the charge log (seed ${SEED})`, () => {
  const seen = new Map<string, number>();
  const count = (name: string) => seen.set(name, (seen.get(name) ?? 0) + 1);

  for (let round = 0; round < ROUNDS; round++) {
    const int = makeRng(SEED + round * 7919);
    let now = Date.UTC(2027, 10, 1) + int(0, 150) * DAY + int(0, DAY - 1);
    let window: SpendLimitWindow = WINDOWS[int(0, 2)]!;
    const row = makeRow(window, now);
    let resetAt = now;
    let changedAt = now;
    let start = now;
    const holds: number[] = [];
    const charges: { heldAt: number; net: number }[] = [];
    const spentSince = (from: number) =>
      BigInt(charges.filter((c) => c.heldAt >= from).reduce((sum, c) => sum + c.net, 0));
    const roll = () => {
      const boundary = periodStart(window, now);
      if (boundary <= start || boundary <= changedAt) return;
      if (spentSince(start) > 0n) count(`rolled-${window}`);
      start = boundary;
    };

    for (let step = 0; step < STEPS; step++) {
      now += [1, int(1, MINUTE), int(1, DAY), int(1, 45 * DAY)][int(0, 9) < 8 ? int(0, 2) : 3]!;
      const before = row.reserved_atoms;
      rolloverKeySpendInMemory(row, now);
      roll();

      const action = int(0, 9);
      if (action <= 2) holds.push(now);
      else if (action <= 5 && holds.length > 0) {
        const [heldAt] = holds.splice(int(0, holds.length - 1), 1);
        const net = int(1, 100);
        charges.push({ heldAt: heldAt!, net });
        countKeySpend(row, heldAt!, BigInt(net));
        count(heldAt! < start ? "settled-after-rollover" : "settled");
      } else if (action === 6 && charges.length > 0) {
        const charge = charges[int(0, charges.length - 1)]!;
        const delta = int(0, 1) === 0 ? int(1, 30) : -int(0, charge.net);
        charge.net += delta;
        countKeySpend(row, charge.heldAt, BigInt(delta));
        count("corrected");
      } else if (action === 7 && int(0, 3) === 0) {
        resetAt = now;
        start = now;
        for (const name of ["current", "monthly", "lifetime"] as const)
          row[name] = { start_ms: now, spent_atoms: 0n };
        count("reset");
      } else if (action >= 8) {
        const next = WINDOWS[int(0, 2)]!;
        if (next !== window) {
          const spent = spentSince(start);
          const opened = Math.max(resetAt, periodStart(next, now));
          if (opened < start) count(`widened-${window}-to-${next}`);
          else if (start < opened && spent > spentSince(opened)) count(`kept-${window}-to-${next}`);
          start = Math.min(start, opened);
          changedAt = now;
          window = next;
          changeKeySpendWindow(row, next, now);
          expect(row.current.spent_atoms).toBeGreaterThanOrEqual(spent);
        }
      }

      const label = `round ${round} step ${step} window ${window}`;
      expect(row.spend_limit_window, label).toBe(window);
      expect(row.current, label).toEqual({ start_ms: start, spent_atoms: spentSince(start) });
      const monthStart = Math.max(resetAt, periodStart("MONTHLY", now));
      expect(row.monthly.spent_atoms, label).toBe(spentSince(monthStart));
      expect(row.lifetime.spent_atoms, label).toBe(spentSince(resetAt));
      expect(row.reserved_atoms, label).toBe(before);
    }
  }

  for (const name of [
    "rolled-DAILY",
    "rolled-MONTHLY",
    "settled",
    "settled-after-rollover",
    "corrected",
    "reset",
    "widened-DAILY-to-MONTHLY",
    "widened-DAILY-to-LIFETIME",
    "widened-MONTHLY-to-LIFETIME",
    "kept-LIFETIME-to-DAILY",
    "kept-LIFETIME-to-MONTHLY",
    "kept-MONTHLY-to-DAILY",
  ]) {
    expect(seen.get(name) ?? 0, name).toBeGreaterThan(0);
  }
});

const FEB_28 = Date.UTC(2028, 1, 28, 15);

test.each([
  {
    name: "a lifetime amount stays until the next UTC day",
    path: ["LIFETIME", "DAILY"],
    spent: [70n, 70n, 0n, 0n],
  },
  {
    name: "a lifetime amount stays until the next UTC month",
    path: ["LIFETIME", "MONTHLY"],
    spent: [70n, 70n, 70n, 0n],
  },
  {
    name: "a monthly amount stays until the next UTC day",
    path: ["MONTHLY", "DAILY"],
    spent: [40n, 40n, 0n, 0n],
  },
] as const)("property: after a window change, $name", ({ path: [from, to], spent }) => {
  const row = makeRow(from, Date.UTC(2028, 0, 10));
  countKeySpend(row, Date.UTC(2028, 0, 10), 30n);
  rolloverKeySpendInMemory(row, FEB_28 - DAY);
  countKeySpend(row, FEB_28 - DAY, 40n);

  changeKeySpendWindow(row, to, FEB_28);
  const observed = [
    FEB_28,
    Date.UTC(2028, 1, 28, 23, 59, 59, 999),
    Date.UTC(2028, 1, 29),
    Date.UTC(2028, 2, 1),
  ].map((at) => {
    rolloverKeySpendInMemory(row, at);
    return row.current.spent_atoms;
  });
  expect(observed).toEqual([...spent]);
});

test("property: changing MONTHLY to DAILY and back after a UTC day keeps the month's total", () => {
  const row = makeRow("MONTHLY", Date.UTC(2028, 0, 10));
  rolloverKeySpendInMemory(row, FEB_28 - DAY);
  countKeySpend(row, FEB_28 - DAY, 40n);
  changeKeySpendWindow(row, "DAILY", FEB_28);
  rolloverKeySpendInMemory(row, FEB_28 + DAY);
  countKeySpend(row, FEB_28 + DAY, 5n);
  expect(row.current.spent_atoms).toBe(5n);

  changeKeySpendWindow(row, "MONTHLY", FEB_28 + DAY);
  expect(row.current).toEqual({ start_ms: Date.UTC(2028, 1, 1), spent_atoms: 45n });
});

test("property: an expired period rolls over under the old window before the window changes", () => {
  const row = makeRow("MONTHLY", Date.UTC(2028, 0, 10));
  countKeySpend(row, Date.UTC(2028, 0, 10), 40n);
  changeKeySpendWindow(row, "DAILY", FEB_28);
  expect(row.current).toEqual({ start_ms: Date.UTC(2028, 1, 1), spent_atoms: 0n });
  expect(row.lifetime.spent_atoms).toBe(40n);
});
