import { expect, test } from "bun:test";
import {
  calculateCompiledCostAtoms,
  canonical,
  compilePricing,
  type Pricing,
} from "@gateway/kernel";
import type { Usage } from "@gateway/ai/values";
import { MicroBatchQueue } from "../micro-batch.ts";
import {
  CELL_COUNT,
  outboxShard,
  SETTLEMENT_LANES,
  sha256Hex,
  SUPPLIER_CELLS_PER_LANE,
  usageCanonicalAndDigest,
  walletAdmissionError,
  walletLane,
  type WalletRow,
} from "../funds.ts";
import { priceSettlement } from "../settlement-pricing.ts";
import type { CommitTerminalInput } from "../types.ts";

test("adaptive MicroBatchQueue flushes immediately when idle and batches concurrent arrivals while busy", async () => {
  const batchSizes: number[] = [];
  let releaseFirst!: () => void;
  const firstBusy = new Promise<void>((r) => {
    releaseFirst = r;
  });
  let calls = 0;
  const queue = new MicroBatchQueue<number, number>(
    async (items) => {
      batchSizes.push(items.length);
      if (++calls === 1) await firstBusy;
      return items.map((x) => x * 2);
    },
    64,
    250,
    1,
  );

  const t0 = performance.now();
  const p1 = queue.enqueue(1);
  await Bun.sleep(5);
  expect(batchSizes).toEqual([1]);
  expect(performance.now() - t0).toBeLessThan(100);

  const queued = [queue.enqueue(2), queue.enqueue(3), queue.enqueue(4)];
  releaseFirst();
  expect(await p1).toBe(2);
  expect(await Promise.all(queued)).toEqual([4, 6, 8]);
  expect(batchSizes).toEqual([1, 3]);
  await queue.drain();
});

test.each([2, 3, 5])(
  "property: separate arrivals in a sustained burst share a durable batch of %i",
  async (size) => {
    const batches: number[][] = [];
    const queue = new MicroBatchQueue<number, number>(
      async (items) => {
        batches.push(items);
        return items;
      },
      size,
      60000,
      1,
      "collect-bursts",
    );
    expect(await queue.enqueue(1)).toBe(1);
    await Promise.resolve();
    const ids = Array.from({ length: size }, (_, i) => i + 2);
    const results: Promise<number>[] = [];
    for (const id of ids) {
      results.push(queue.enqueue(id));
      await Promise.resolve();
      if (results.length < size) expect(batches).toEqual([[1]]);
    }
    expect(await Promise.all(results)).toEqual(ids);
    expect(batches).toEqual([[1], ids]);
    await queue.drain();
  },
);

test.each([2, 3, 5])(
  "property: idle work after an in-flight commit with concurrency %i skips the former batch timer",
  async (concurrency) => {
    const batches: number[][] = [];
    const first = Promise.withResolvers<void>();
    const queue = new MicroBatchQueue<number, number>(
      async (items) => {
        batches.push(items);
        if (items.includes(1)) await first.promise;
        return items;
      },
      64,
      60000,
      concurrency,
    );
    const a = queue.enqueue(1);
    await Promise.resolve();
    const b = queue.enqueue(2);
    first.resolve();
    await Promise.all([a, b]);
    await Promise.resolve();
    const c = queue.enqueue(3);
    await Promise.resolve();
    const flushed = batches.slice();
    await queue.drain();
    expect(await c).toBe(3);
    expect(flushed).toEqual([[1], [2], [3]]);
  },
);

test("adaptive MicroBatchQueue flushes consecutive low-concurrency arrivals separated by 1ms with zero timer wait", async () => {
  const batches: number[][] = [];
  const queue = new MicroBatchQueue<number, number>(
    async (items) => {
      batches.push(items);
      return items.map((n) => n * 10);
    },
    64,
    60_000,
    1,
    "adaptive",
  );
  const started = performance.now();
  expect(await queue.enqueue(1)).toBe(10);
  await Bun.sleep(1);
  expect(await queue.enqueue(2)).toBe(20);
  await Bun.sleep(1);
  expect(await queue.enqueue(3)).toBe(30);
  expect(performance.now() - started).toBeLessThan(1000);
  expect(batches).toEqual([[1], [2], [3]]);
  await queue.drain();
});

test("adaptive MicroBatchQueue coalesces concurrent arrivals during an in-flight batch and flushes immediately on completion", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const batches: number[][] = [];
  const queue = new MicroBatchQueue<number, number>(
    async (items) => {
      batches.push(items);
      if (items.includes(1)) {
        started.resolve();
        await release.promise;
      }
      return items.map((n) => n + 100);
    },
    64,
    60_000,
    2,
    "adaptive",
  );
  const first = queue.enqueue(1);
  await started.promise;
  const second = queue.enqueue(2);
  await Bun.sleep(1);
  const third = queue.enqueue(3);
  await Bun.sleep(1);
  const fourth = queue.enqueue(4);
  expect(batches).toEqual([[1]]);
  const flushStarted = performance.now();
  release.resolve();
  expect(await Promise.all([first, second, third, fourth])).toEqual([101, 102, 103, 104]);
  expect(performance.now() - flushStarted).toBeLessThan(1000);
  expect(batches).toEqual([[1], [2, 3, 4]]);
  await queue.drain();
});

test("adaptive MicroBatchQueue flushes immediately when pending reaches maxBatch with spare concurrency", async () => {
  const firstStarted = Promise.withResolvers<void>();
  const secondStarted = Promise.withResolvers<void>();
  const releaseFirst = Promise.withResolvers<void>();
  const batches: number[][] = [];
  const queue = new MicroBatchQueue<number, number>(
    async (items) => {
      batches.push(items);
      if (items.includes(1)) {
        firstStarted.resolve();
        await releaseFirst.promise;
      } else {
        secondStarted.resolve();
      }
      return items;
    },
    2,
    60_000,
    2,
    "adaptive",
  );
  const first = queue.enqueue(1);
  await firstStarted.promise;
  const second = queue.enqueue(2);
  await Promise.resolve();
  expect(batches).toEqual([[1]]);
  const third = queue.enqueue(3);
  await secondStarted.promise;
  expect(batches).toEqual([[1], [2, 3]]);
  expect(await Promise.all([second, third])).toEqual([2, 3]);
  releaseFirst.resolve();
  expect(await first).toBe(1);
  await queue.drain();
});

test("adaptive MicroBatchQueue with coalesceThreshold flushes immediately below threshold, coalesces up to maxBatch or waitMs at/above threshold, and drain flushes immediately", async () => {
  const firstStarted = Promise.withResolvers<void>();
  const releaseFirst = Promise.withResolvers<void>();
  const batches: number[][] = [];
  const queue = new MicroBatchQueue<number, number>(
    async (items) => {
      batches.push(items);
      if (items[0] === 1) {
        firstStarted.resolve();
        await releaseFirst.promise;
      }
      return items;
    },
    6,
    80,
    1,
    "adaptive",
    3,
  );

  const p1 = queue.enqueue(1);
  await firstStarted.promise;
  const lowBatch = [queue.enqueue(2), queue.enqueue(3)];
  releaseFirst.resolve();
  const tLow = performance.now();
  expect(await Promise.all([p1, ...lowBatch])).toEqual([1, 2, 3]);
  expect(performance.now() - tLow).toBeLessThan(40);
  expect(batches).toEqual([[1], [2, 3]]);

  const holdStarted = Promise.withResolvers<void>();
  const releaseHold = Promise.withResolvers<void>();
  const batches2: number[][] = [];
  const queue2 = new MicroBatchQueue<number, number>(
    async (items) => {
      batches2.push(items);
      if (items[0] === 10) {
        holdStarted.resolve();
        await releaseHold.promise;
      }
      return items;
    },
    6,
    60,
    1,
    "adaptive",
    3,
  );
  const h1 = queue2.enqueue(10);
  await holdStarted.promise;
  const mid = [queue2.enqueue(11), queue2.enqueue(12), queue2.enqueue(13)];
  releaseHold.resolve();
  expect(await h1).toBe(10);
  await Bun.sleep(10);
  expect(batches2).toEqual([[10]]);
  const tail = [queue2.enqueue(14), queue2.enqueue(15), queue2.enqueue(16)];
  const tFull = performance.now();
  expect(await Promise.all([...mid, ...tail])).toEqual([11, 12, 13, 14, 15, 16]);
  expect(performance.now() - tFull).toBeLessThan(35);
  expect(batches2).toEqual([[10], [11, 12, 13, 14, 15, 16]]);

  const drainStarted = Promise.withResolvers<void>();
  const releaseDrain = Promise.withResolvers<void>();
  const batches3: number[][] = [];
  const queue3 = new MicroBatchQueue<number, number>(
    async (items) => {
      batches3.push(items);
      if (items[0] === 20) {
        drainStarted.resolve();
        await releaseDrain.promise;
      }
      return items;
    },
    6,
    5_000,
    1,
    "adaptive",
    3,
  );
  const d1 = queue3.enqueue(20);
  await drainStarted.promise;
  const dRest = [queue3.enqueue(21), queue3.enqueue(22), queue3.enqueue(23)];
  releaseDrain.resolve();
  expect(await d1).toBe(20);
  await Bun.sleep(5);
  expect(batches3).toEqual([[20]]);
  const tDrain = performance.now();
  await queue3.drain();
  expect(performance.now() - tDrain).toBeLessThan(500);
  expect(await Promise.all(dRest)).toEqual([21, 22, 23]);
  expect(batches3).toEqual([[20], [21, 22, 23]]);
  await queue.drain();
  await queue2.drain();
});

test("calculateCompiledCostAtoms prices safe, large, fractional, and duration usage exactly", () => {
  const pricingInt: Pricing = {
    currency: "USD",
    rates: {
      input_tokens: { numerator: "10", denominator: "1" },
      cached_input_tokens: { numerator: "5", denominator: "1" },
      output_tokens: { numerator: "20", denominator: "1" },
    },
  };
  const compiledInt = compilePricing(pricingInt);
  const cases: [Usage, bigint][] = [
    [{ input_tokens: "7", cached_input_tokens: "3", output_tokens: "5" }, 185n],
    [{ input_tokens: "0", output_tokens: "0" }, 0n],
    [
      { input_tokens: "123456789012345678901", output_tokens: "999999999999999" },
      1234587890123456788990n,
    ],
  ];
  for (const [u, expected] of cases) {
    expect(calculateCompiledCostAtoms(u, compiledInt)).toBe(expected);
  }

  const pricingFrac: Pricing = {
    currency: "USD",
    rates: {
      input_tokens: { numerator: "1", denominator: "3" },
      output_tokens: { numerator: "2", denominator: "3" },
      audio_seconds: { numerator: "7", denominator: "2" },
    },
  };
  const compiledFrac = compilePricing(pricingFrac);
  const uFrac: Usage = { input_tokens: "1", output_tokens: "1", audio_seconds: "1.25" };
  expect(calculateCompiledCostAtoms(uFrac, compiledFrac)).toBe(6n);

  expect(() => calculateCompiledCostAtoms({ input_tokens: "-5" } as Usage, compiledInt)).toThrow();
  expect(() =>
    calculateCompiledCostAtoms({ unknown_dim: "5" } as unknown as Usage, compiledInt),
  ).toThrow();
  const hugePricing: Pricing = {
    currency: "USD",
    rates: { input_tokens: { numerator: "1000000000000000000000000000000", denominator: "1" } },
  };
  const compiledHuge = compilePricing(hugePricing);
  expect(() => calculateCompiledCostAtoms({ input_tokens: "10000000000" }, compiledHuge)).toThrow(
    RangeError,
  );
});

test("property: usage digest is independent of insertion order, hashing entry point and cache eviction", () => {
  const cases = [
    {
      entries: [
        ["cached_input_tokens", "3"],
        ["input_tokens", "17"],
        ["output_tokens", "23"],
      ],
      canonicalWire: '{"cached_input_tokens":"3","input_tokens":"17","output_tokens":"23"}',
    },
    {
      entries: [
        ["audio_seconds", "1.25"],
        ["requests", "1"],
        ["video_seconds", "17"],
      ],
      canonicalWire: '{"audio_seconds":"1.25","requests":"1","video_seconds":"17"}',
    },
    {
      entries: [
        ["input_tokens", "17"],
        ["opaque", { y: 2, x: "value" }],
        ["output_tokens", "23"],
      ],
      canonicalWire: '{"input_tokens":"17","opaque":{"x":"value","y":2},"output_tokens":"23"}',
    },
  ] as const;
  const orderings = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ] as const;
  for (const round of [0, 1]) {
    if (round > 0) {
      for (let index = 0; index <= 2048; index++) {
        sha256Hex({ input_tokens: String(10_000 + index) });
      }
    }
    for (const { entries, canonicalWire } of cases) {
      const expected = new Bun.CryptoHasher("sha256").update(canonicalWire).digest("hex");
      for (const order of orderings) {
        const usage = Object.fromEntries(order.map((index) => entries[index]));
        const persisted = usageCanonicalAndDigest(usage);
        expect(JSON.parse(persisted.json)).toEqual(usage);
        expect(persisted.digest).toBe(expected);
        expect(sha256Hex(usage)).toBe(expected);
      }
    }
  }
});

test("sha256Hex fast path matches canonical SHA-256 and outboxShard stays in 0..15", () => {
  const samples: unknown[] = [
    { output_tokens: "5", input_tokens: "7", cached_input_tokens: "3" },
    { audio_seconds: "12.5", requests: "1" },
    {},
    { nested: { a: 1 }, list: [1, 2] },
  ];
  for (const sample of samples) {
    const expected = new Bun.CryptoHasher("sha256").update(canonical(sample)).digest("hex");
    expect(sha256Hex(sample)).toBe(expected);
  }
  expect(() => sha256Hex({ input_tokens: "5", output_tokens: undefined })).toThrow(
    "Invalid JSON value",
  );
  for (let i = 0; i < 64; i++) {
    const shard = outboxShard(crypto.randomUUID());
    expect(shard).toBeGreaterThanOrEqual(0);
    expect(shard).toBeLessThan(16);
  }
  expect(outboxShard(null)).toBe(0);
});

test("symptom: settlement charges only the input when supplier-priced output evidence is absent", () => {
  const item = {
    request_id: "request",
    selected_attempt_id: "attempt",
    channel_id: "channel",
    billing_price_id: "customer-price",
    cost_version_id: "supplier-price",
    billing_pricing: {
      currency: "USD",
      rates: { input_tokens: { numerator: "2", denominator: "1" } },
    },
    supplier_pricing: {
      currency: "USD",
      rates: { output_tokens: { numerator: "4", denominator: "1" } },
    },
    billing_basis: "PROVIDER_USAGE",
    supplier_basis: "PROVIDER_USAGE",
    supplier_currency: "USD",
    usage: { input_tokens: "3" },
  } satisfies CommitTerminalInput;
  for (const input of [0n, 1n, 101n]) {
    for (const output of [0n, 2n, 503n]) {
      for (const swap of [false, true]) {
        const priced = swap
          ? {
              ...item,
              billing_pricing: item.supplier_pricing,
              supplier_pricing: item.billing_pricing,
            }
          : item;
        const both = { input_tokens: String(input), output_tokens: String(output) };
        const customer = swap ? output * 4n : input * 2n;
        const supplier = swap ? input * 2n : output * 4n;
        expect(priceSettlement({ ...priced, usage: both })).toEqual({
          customerAtoms: customer,
          supplierAtoms: supplier,
        });
        for (const side of ["billing", "supplier"] as const) {
          const usage = { ...both };
          const missing = (side === "billing") === swap ? "output_tokens" : "input_tokens";
          const partial: Usage = usage;
          delete partial[missing];
          expect(() => priceSettlement({ ...priced, usage: partial })).toThrow(
            "Upstream omitted token usage required by pricing",
          );
          if (side === "supplier") {
            expect(
              priceSettlement({ ...priced, usage: partial, supplier_cost_atoms_override: "19" }),
            ).toEqual({ customerAtoms: customer, supplierAtoms: 19n });
          }
        }
      }
    }
  }
  expect(() => priceSettlement(item)).toThrow("Upstream omitted token usage required by pricing");
  expect(priceSettlement({ ...item, usage: { input_tokens: "3", output_tokens: "0" } })).toEqual({
    customerAtoms: 6n,
    supplierAtoms: 0n,
  });
  expect(priceSettlement({ ...item, supplier_cost_atoms_override: "9" })).toEqual({
    customerAtoms: 6n,
    supplierAtoms: 9n,
  });
});

test("priceSettlement synthesizes aggregate cache write totals, rejects partial or conflicting TTLs, and allows explicit zero cache writes", () => {
  const baseItem = {
    request_id: "req-cache",
    selected_attempt_id: "att-cache",
    channel_id: "ch-cache",
    billing_price_id: "cp-cache",
    cost_version_id: "sp-cache",
    billing_pricing: {
      currency: "USD",
      rates: {
        input_tokens: { numerator: "1", denominator: "1" },
        output_tokens: { numerator: "1", denominator: "1" },
        cache_write_tokens: { numerator: "2", denominator: "1" },
      },
    },
    supplier_pricing: {
      currency: "USD",
      rates: {
        input_tokens: { numerator: "1", denominator: "1" },
        output_tokens: { numerator: "1", denominator: "1" },
      },
    },
    billing_basis: "PROVIDER_USAGE" as const,
    supplier_basis: "PROVIDER_USAGE" as const,
    supplier_currency: "USD",
    usage: {
      input_tokens: "10",
      output_tokens: "5",
      cache_write_5m_tokens: "100",
      cache_write_1h_tokens: "200",
    },
  } satisfies CommitTerminalInput;

  expect(priceSettlement(baseItem)).toEqual({ customerAtoms: 615n, supplierAtoms: 15n });

  expect(() =>
    priceSettlement({
      ...baseItem,
      usage: { input_tokens: "10", output_tokens: "5", cache_write_5m_tokens: "100" },
    }),
  ).toThrow("Upstream omitted cache write usage required by pricing");

  const ttlPricing = {
    currency: "USD",
    rates: {
      input_tokens: { numerator: "1", denominator: "1" },
      output_tokens: { numerator: "1", denominator: "1" },
      cache_write_5m_tokens: { numerator: "2", denominator: "1" },
      cache_write_1h_tokens: { numerator: "3", denominator: "1" },
    },
  };
  expect(() =>
    priceSettlement({
      ...baseItem,
      billing_pricing: ttlPricing,
      usage: { input_tokens: "10", output_tokens: "5", cache_write_tokens: "100" },
    }),
  ).toThrow("Upstream omitted cache write usage required by pricing");

  expect(
    priceSettlement({
      ...baseItem,
      billing_pricing: ttlPricing,
      usage: { input_tokens: "10", output_tokens: "5", cache_write_tokens: "0" },
    }),
  ).toEqual({ customerAtoms: 15n, supplierAtoms: 15n });

  for (const conflicting of [
    {
      input_tokens: "10",
      output_tokens: "5",
      cache_write_tokens: "100",
      cache_write_5m_tokens: "150",
    },
    {
      input_tokens: "10",
      output_tokens: "5",
      cache_write_tokens: "100",
      cache_write_5m_tokens: "60",
      cache_write_1h_tokens: "60",
    },
  ]) {
    expect(() => priceSettlement({ ...baseItem, usage: conflicting })).toThrow(
      "Provider cache write partitions disagree",
    );
  }

  expect(
    priceSettlement({
      ...baseItem,
      billing_basis: "INPUT_CHARACTERS",
      billing_pricing: {
        currency: "USD",
        rates: { characters: { numerator: "3", denominator: "1" } },
      },
      supplier_basis: "REQUEST_COMPLETION",
      supplier_pricing: {
        currency: "USD",
        rates: { requests: { numerator: "7", denominator: "1" } },
      },
      input_characters: "12",
      usage: { requests: "1" },
    }),
  ).toEqual({ customerAtoms: 36n, supplierAtoms: 7n });

  expect(() => priceSettlement({ ...baseItem, supplier_cost_atoms_override: "-1" })).toThrow(
    "Invalid supplier_cost_atoms_override",
  );
});

test("2-lane sharding partitions 16 cells evenly and walletAdmissionError rejects frozen wallets and unsettled debt", () => {
  expect(SETTLEMENT_LANES).toBe(2);
  expect(CELL_COUNT).toBe(16);
  expect(SUPPLIER_CELLS_PER_LANE).toBe(8);
  const seenLanes = new Set<number>();
  for (let nibble = 0; nibble < 16; nibble++) {
    const id = `00000000-0000-4000-8000-00000000000${nibble.toString(16)}`;
    const lane = walletLane(id);
    expect(lane).toBeGreaterThanOrEqual(0);
    expect(lane).toBeLessThan(2);
    seenLanes.add(lane);
  }
  expect(seenLanes.size).toBe(2);

  const wallet: WalletRow = {
    id: crypto.randomUUID(),
    billing_account_id: crypto.randomUUID(),
    currency: "PTS",
    policy: "GIFT_FIRST",
    available_atoms: 100n,
    reserved_atoms: 400n,
    spent_atoms: 0n,
    expired_atoms: 0n,
    debt_atoms: 350n,
    credit_limit_atoms: 500n,
    credit_reserved_atoms: 0n,
    credit_policy_version: 0n,
    manual_frozen: false,
    evidence_disputed: false,
    freeze_reason: null,
    dirty: false,
  };
  expect(walletAdmissionError({ ...wallet, debt_atoms: 0n })).toBeNull();
  expect(walletAdmissionError(wallet)).toEqual({
    code: "insufficient_balance",
    message: "Wallet has unsettled debt",
  });
  expect(walletAdmissionError({ ...wallet, debt_atoms: 501n })).toEqual({
    code: "wallet_frozen",
    message: "Wallet frozen: DEBT_EXCEEDS_CREDIT_LIMIT",
  });
});

test.each([2, 3, 7])(
  "property: a busy ledger queue returns exactly one ordered result per item in batches of at most %i",
  async (capacity) => {
    for (const mode of ["immediate", "collect-bursts", "adaptive"] as const) {
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const batches: number[][] = [];
      const queue = new MicroBatchQueue<number, string>(
        async (items) => {
          batches.push(items);
          if (items.includes(0)) {
            started.resolve();
            await release.promise;
          }
          return items.map((n) => "receipt-" + n);
        },
        capacity,
        60_000,
        1,
        mode,
      );
      const first = queue.enqueue(0);
      await started.promise;
      const ids = Array.from({ length: 2 * capacity + 1 }, (_, n) => n + 1);
      const requests = ids.map((id) => queue.enqueue(id));
      release.resolve();
      await queue.drain();
      const receipts: string[] = await Promise.all([first, ...requests]);
      expect(receipts).toEqual([0, ...ids].map((n) => "receipt-" + n));
      expect(batches[0]).toEqual([0]);
      expect(batches.slice(1).map((batch) => batch.length)).toEqual([capacity, capacity, 1]);
      expect(batches.flat()).toEqual([0, ...ids]);
    }
  },
);

test.each(["abort", "deadline", "capacity"] as const)(
  "property: a %s admission stays queued behind a blocked transaction and executes after cancellation",
  async (kind) => {
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const executed: number[] = [];
    const queue = new MicroBatchQueue<number, number>(
      async (items) => {
        executed.push(...items);
        started.resolve();
        await gate.promise;
        return items;
      },
      1,
      0,
      1,
    );
    const owner = new AbortController();
    const first = queue.enqueue(1, { signal: owner.signal, onDrop: () => -1 });
    await started.promise;
    const pending = new AbortController();
    const second = queue.enqueue(2, {
      signal: pending.signal,
      deadline: kind === "deadline" ? performance.now() - 1 : undefined,
      capacity: kind === "capacity" ? 0 : 1,
      onDrop: () => -2,
    });
    owner.abort();
    if (kind === "abort") pending.abort();
    const beforeRelease = await Promise.race([second, Promise.resolve(0)]);
    gate.resolve();
    await queue.drain();
    expect([beforeRelease, await first, await second]).toEqual([-2, 1, -2]);
    expect(executed).toEqual([1]);
  },
);
