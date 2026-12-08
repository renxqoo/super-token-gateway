import { expect, test } from "bun:test";
import type { ChannelRecord, PriceVersionRecord, RouteRecord } from "@gateway/ledger";
import { convertAtomsBySnapshotFx } from "../pricing.ts";
import { planAttemptWindow } from "../inference/failover-guards.ts";
import { checkMarginGuard } from "../inference/margin-guard.ts";
import { createInferenceAccounting } from "../inference/accounting.ts";
import { makeSnapshot } from "./proxy-fixture.ts";

function makeFxSnapshot(
  rates: Array<{
    id: string;
    base_currency: string;
    quote_currency: string;
    rate_numerator: string;
    rate_denominator: string;
    effective_from: string;
    effective_to?: string | null;
  }>,
) {
  const snap = makeSnapshot(1, [], []);
  snap.fxRateVersions = rates.map((rate) => ({
    ...rate,
    effective_to: rate.effective_to ?? null,
    source_digest: "test",
  }));
  return snap;
}

function stubPrice(
  id: string,
  side: "CUSTOMER" | "SUPPLIER",
  currency: string,
  basis: PriceVersionRecord["basis"] = "REQUEST_COMPLETION",
): PriceVersionRecord {
  return {
    id,
    side,
    currency,
    basis,
    rates: { requests: { numerator: "1", denominator: "1" } },
    ceilings: {},
    source_digest: "test",
  };
}

function stubChannel(id: string, accountId: string): ChannelRecord {
  return {
    id,
    account_id: accountId,
    name: id,
    kind: "openai",
    provider_plugin_id: null,
    base_url: "https://api.example.test/v1",
    secret_ciphertext: "cipher",
    rpm: 60,
    concurrency: 10,
    enabled: true,
    routing_policy: {},
    adapter_config: {},
    config_revision: 1,
  };
}

function stubRoute(modelName: string, channelId: string): RouteRecord {
  return {
    id: `route-${channelId}`,
    model_name: modelName,
    channel_id: channelId,
    upstream_model: modelName,
    operations: ["chat"],
    billing_price_id: "cust",
    cost_version_id: "sup",
    priority: 10,
    weight: 10,
    enabled: true,
    plugin_pipeline: [],
    adapter_overrides: {},
    request_policy: {},
    retry_policy: {},
  };
}

test("symptom: convertAtomsBySnapshotFx accepts zero rates and always rounds customer revenue up", () => {
  const zeroSnap = makeFxSnapshot([
    {
      id: "fx-zero",
      base_currency: "USD",
      quote_currency: "CNY",
      rate_numerator: "0",
      rate_denominator: "1",
      effective_from: "2026-01-01T00:00:00.000Z",
    },
  ]);
  expect(convertAtomsBySnapshotFx(zeroSnap, 100n, "USD", "CNY", Date.UTC(2026, 6, 1))).toBeNull();
  expect(convertAtomsBySnapshotFx(zeroSnap, 100n, "CNY", "USD", Date.UTC(2026, 6, 1))).toBeNull();

  const fracSnap = makeFxSnapshot([
    {
      id: "fx-frac",
      base_currency: "CNY",
      quote_currency: "USD",
      rate_numerator: "1",
      rate_denominator: "3",
      effective_from: "2026-01-01T00:00:00.000Z",
    },
  ]);
  const customerPrice = stubPrice("cust-cny", "CUSTOMER", "CNY");
  const supplierPrice = stubPrice("sup-usd", "SUPPLIER", "USD");
  const channel = stubChannel("ch-1", "acct-1");
  const route = stubRoute("m", "ch-1");

  const evalRes = checkMarginGuard({
    request: {
      snap: fracSnap,
      deps: {},
      operation: "chat",
      isStream: false,
      model: { name: "m" },
      billingAccount: { id: "ba-1", currency: "CNY", customer_group_id: null },
      routing: { failover: { marginGuard: { default_mode: "no_loss", currency: "USD" } } },
      state: { adaptiveRouting: { outputEstimate: () => undefined } },
    } as never,
    accounting: {
      quote: () => ({ customerAtoms: "100", supplierAtoms: "34" }),
    } as never,
    cand: {
      channel,
      route,
      billingPrice: customerPrice,
      costPrice: supplierPrice,
    } as never,
    candBilling: {
      price: customerPrice,
      overrideId: null,
      discountNumerator: "1",
      discountDenominator: "1",
      cacheKey: "k",
    } as never,
    switchMeasurement: { inputTokens: 10, outputTokens: 10 } as never,
    quote: { customerAtoms: "100", supplierAtoms: "34" },
    bound: 100,
  });
  expect(evalRes.allowed).toBe(false);
});

test("property: planAttemptWindow applies admission allowance when fallback or route timeout disables relax", () => {
  const before = performance.now();
  const nonRelaxed = planAttemptWindow(
    {
      firstByteDeadlineMs: null,
      requestStart: before,
      isStream: false,
      deps: {
        config: {
          connectTimeoutMs: 5_000,
          attemptTimeoutMs: 10_000,
          defaultFirstContentTimeoutMs: 10_000,
          streamIdleTimeoutMs: 10_000,
        },
      },
    } as never,
    {
      route: { retry_policy: { max_attempts: 2, attempt_timeout_ms: 10_000 } },
      channel: { routing_policy: {} },
    } as never,
    true,
  );
  expect(nonRelaxed.executionDeadlineMs - before).toBeGreaterThanOrEqual(39_000);
});

test("symptom: InferenceAccounting leaves dispatched=true after switchSupplier and marks an unsent hold UNKNOWN", async () => {
  const actions: string[] = [];
  const ledger = {
    async acquireHold() {
      return { ok: true, replayed: false, held_atoms: "100" };
    },
    async switchSupplierAttempt() {
      return { ok: true, held_atoms: "100" };
    },
    async releaseHold(_reqId: string, scope: string) {
      actions.push(`release:${scope}`);
    },
    async markUnknown() {
      actions.push("unknown");
    },
  };
  const customerPrice = stubPrice("cp", "CUSTOMER", "USD");
  const supplierPrice = stubPrice("sp", "SUPPLIER", "USD");
  const cand = {
    channel: stubChannel("ch-1", "sup-1"),
    account: { id: "sup-1" },
    route: stubRoute("m", "ch-1"),
    billingPrice: customerPrice,
    costPrice: supplierPrice,
  };
  const request = {
    deps: { ledger, config: { holdTtlMs: 30_000 } },
    state: { cachedExpiresAt: () => new Date(Date.now() + 60_000).toISOString() },
    requestId: "req-1",
    operation: "chat",
    billingAccount: { id: "ba-1", currency: "USD" },
    key: { id: "key-1" },
    model: { name: "m" },
    isStream: false,
    maxStreamDurationMs: 0,
  };
  const telemetry = {
    reconciliationReason: () => "test",
    observeAttempt: () => {},
    attemptSnapshot: () => undefined,
  };
  const accounting = createInferenceAccounting(request as never, telemetry as never);
  const quote = {
    candidate: cand as never,
    customer: {
      price: customerPrice,
      overrideId: null,
      discountNumerator: "1",
      discountDenominator: "1",
      cacheKey: "k",
    } as never,
    customerAtoms: "100",
    supplierAtoms: "50",
  };
  await accounting.acquire("att-1", quote, null, performance.now() + 10_000);
  accounting.setDispatched(true);
  accounting.noteRejectedAttempt();
  await accounting.switchSupplier(
    { attemptId: "att-1", outcome: "FAILED" },
    "att-2",
    quote,
    performance.now() + 10_000,
  );
  await accounting.rejectOutstandingHold();
  expect(actions).toEqual(["release:ALL"]);
});

function makeRng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

test("property: convertAtomsBySnapshotFx and checkMarginGuard satisfy conservative FX rounding and order-independent tie-breaks across 400 random cases", () => {
  const rng = makeRng(20261208);
  const nowMs = Date.UTC(2026, 6, 1);
  for (let i = 0; i < 400; i++) {
    const num = BigInt(1 + Math.floor(rng() * 19));
    const den = BigInt(1 + Math.floor(rng() * 19));
    const custAtoms = BigInt(Math.floor(rng() * 10_000));
    const supAtoms = BigInt(Math.floor(rng() * 10_000));
    const rateA = {
      id: "fx-a",
      base_currency: "CNY",
      quote_currency: "USD",
      rate_numerator: String(num),
      rate_denominator: String(den),
      effective_from: "2026-01-01T00:00:00.000Z",
    };
    const rateB = {
      id: "fx-b",
      base_currency: "CNY",
      quote_currency: "USD",
      rate_numerator: String(num + 1n),
      rate_denominator: String(den),
      effective_from: "2026-01-01T00:00:00.000Z",
    };
    const snapForward = makeFxSnapshot([rateA, rateB]);
    const snapReverse = makeFxSnapshot([rateB, rateA]);
    expect(convertAtomsBySnapshotFx(snapForward, custAtoms, "CNY", "USD", nowMs, "floor")).toBe(
      convertAtomsBySnapshotFx(snapReverse, custAtoms, "CNY", "USD", nowMs, "floor"),
    );

    const singleSnap = makeFxSnapshot([rateA]);
    const floored = convertAtomsBySnapshotFx(singleSnap, custAtoms, "CNY", "USD", nowMs, "floor")!;
    const ceiled = convertAtomsBySnapshotFx(singleSnap, custAtoms, "CNY", "USD", nowMs, "ceil")!;
    expect(floored <= ceiled).toBe(true);
    expect(ceiled - floored <= 1n).toBe(true);
    expect(floored * den <= custAtoms * num).toBe(true);
    expect(ceiled * den >= custAtoms * num).toBe(true);

    const customerPrice = stubPrice("cust", "CUSTOMER", "CNY");
    const supplierPrice = stubPrice("sup", "SUPPLIER", "USD");
    const channel = stubChannel("ch", "acct");
    const route = stubRoute("m", "ch");
    const noLoss = checkMarginGuard({
      request: {
        snap: singleSnap,
        deps: {},
        operation: "chat",
        isStream: false,
        model: { name: "m" },
        billingAccount: { id: "ba", currency: "CNY", customer_group_id: null },
        routing: { failover: { marginGuard: { default_mode: "no_loss", currency: "USD" } } },
        state: { adaptiveRouting: { outputEstimate: () => undefined } },
      } as never,
      accounting: {
        quote: () => ({ customerAtoms: custAtoms.toString(), supplierAtoms: supAtoms.toString() }),
      } as never,
      cand: { channel, route, billingPrice: customerPrice, costPrice: supplierPrice } as never,
      candBilling: {
        price: customerPrice,
        overrideId: null,
        discountNumerator: "1",
        discountDenominator: "1",
        cacheKey: "k",
      } as never,
      switchMeasurement: { inputTokens: 1, outputTokens: 1 } as never,
      quote: { customerAtoms: custAtoms.toString(), supplierAtoms: supAtoms.toString() },
      bound: 100,
    });
    const exactStrictlyLossy = supAtoms * den > custAtoms * num;
    if (exactStrictlyLossy) {
      expect(noLoss.allowed).toBe(false);
    }
  }
});

test("property: InferenceAccounting state machine never marks an unexecuted non-unknown request UNKNOWN across 150 random action traces", async () => {
  const rng = makeRng(20261209);
  for (let trial = 0; trial < 150; trial++) {
    let finalAction: { mode: "release" | "unknown"; knownFailed?: string | undefined } | undefined;
    const ledger = {
      async acquireHold() {
        return { ok: true, replayed: false, held_atoms: "100" };
      },
      async switchSupplierAttempt() {
        return { ok: true, held_atoms: "100" };
      },
      async releaseHold() {
        finalAction = { mode: "release" };
      },
      async markUnknown(
        _reqId: string,
        _pids: unknown,
        _reason: unknown,
        _diag: unknown,
        knownFailed?: string,
      ) {
        finalAction = { mode: "unknown", knownFailed };
      },
    };
    const customerPrice = stubPrice("cp", "CUSTOMER", "USD");
    const supplierPrice = stubPrice("sp", "SUPPLIER", "USD");
    const cand = {
      channel: stubChannel("ch-1", "sup-1"),
      account: { id: "sup-1" },
      route: stubRoute("m", "ch-1"),
      billingPrice: customerPrice,
      costPrice: supplierPrice,
    };
    const accounting = createInferenceAccounting(
      {
        deps: { ledger, config: { holdTtlMs: 30_000 } },
        state: { cachedExpiresAt: () => new Date(Date.now() + 60_000).toISOString() },
        requestId: `req-${trial}`,
        operation: "chat",
        billingAccount: { id: "ba-1", currency: "USD" },
        key: { id: "key-1" },
        model: { name: "m" },
        isStream: false,
        maxStreamDurationMs: 0,
      } as never,
      {
        reconciliationReason: () => "test",
        observeAttempt: () => {},
        attemptSnapshot: () => undefined,
      } as never,
    );
    const quote = {
      candidate: cand as never,
      customer: {
        price: customerPrice,
        overrideId: null,
        discountNumerator: "1",
        discountDenominator: "1",
        cacheKey: "k",
      } as never,
      customerAtoms: "100",
      supplierAtoms: "50",
    };

    let seq = 0;
    let currentId = `att-${++seq}`;
    let disposition: "not_sent" | "at_risk" | "rejected" = "not_sent";
    let anyUnknown = false;
    await accounting.acquire(currentId, quote, null, performance.now() + 10_000);

    const steps = 1 + Math.floor(rng() * 8);
    for (let step = 0; step < steps; step++) {
      const action = Math.floor(rng() * 4);
      if (action === 0) {
        accounting.setDispatched(true);
        disposition = "at_risk";
      } else if (action === 1 && disposition === "at_risk") {
        accounting.noteRejectedAttempt();
        disposition = "rejected";
      } else if (action === 2 && disposition === "at_risk") {
        accounting.noteUnknownAttempt();
        anyUnknown = true;
      } else if (action === 3) {
        const nextId = `att-${++seq}`;
        const prevOutcome = disposition === "at_risk" ? "UNKNOWN" : "FAILED";
        if (prevOutcome === "UNKNOWN") {
          accounting.noteUnknownAttempt();
          anyUnknown = true;
        }
        await accounting.switchSupplier(
          { attemptId: currentId, outcome: prevOutcome },
          nextId,
          quote,
          performance.now() + 10_000,
        );
        currentId = nextId;
        disposition = "not_sent";
      }
    }

    await accounting.rejectOutstandingHold();
    const expectedUnknown = anyUnknown || disposition === "at_risk";
    expect(finalAction?.mode, `trial=${trial}`).toBe(expectedUnknown ? "unknown" : "release");
    if (expectedUnknown) {
      expect(finalAction?.knownFailed, `trial=${trial}`).toBe(
        disposition === "at_risk" ? undefined : currentId,
      );
    }
  }
});

test("property: planAttemptWindow never exceeds requestDeadlineMs and preserves admission allowance when unbounded", () => {
  const before = performance.now();
  for (const firstByte of [null, before + 2_000, before + 60_000]) {
    for (const routeBudget of [undefined, 1_500, 45_000]) {
      for (const hasFallback of [false, true]) {
        for (const routeTimeout of [undefined, 5_000]) {
          for (const allowNoAbort of [true, false]) {
            const win = planAttemptWindow(
              {
                firstByteDeadlineMs: firstByte,
                requestStart: before,
                isStream: false,
                deps: {
                  config: {
                    connectTimeoutMs: 5_000,
                    attemptTimeoutMs: 10_000,
                    defaultFirstContentTimeoutMs: 10_000,
                    streamIdleTimeoutMs: 10_000,
                  },
                },
              } as never,
              {
                route: {
                  retry_policy: {
                    max_attempts: 2,
                    ...(routeTimeout !== undefined ? { attempt_timeout_ms: routeTimeout } : {}),
                    ...(routeBudget !== undefined
                      ? { total_first_content_budget_ms: routeBudget }
                      : {}),
                    allow_final_attempt_no_abort: allowNoAbort,
                  },
                },
                channel: { routing_policy: {} },
              } as never,
              hasFallback,
            );
            expect(win.executionDeadlineMs <= win.requestDeadlineMs).toBe(true);
            if (win.requestDeadlineMs === Infinity) {
              const expectedAllowance =
                !hasFallback && routeTimeout === undefined && allowNoAbort ? 0 : 30_000;
              expect(win.executionDeadlineMs - before).toBeGreaterThanOrEqual(
                expectedAllowance + win.timeouts.attemptTimeoutMs - 500,
              );
            }
          }
        }
      }
    }
  }
});
