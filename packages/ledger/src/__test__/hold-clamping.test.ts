import { expect, test } from "bun:test";
import type { LotRow, WalletRow } from "../funds.ts";
import type { KeySpendRow } from "../key-spend.ts";
import {
  allocateOrClampCustomerHold,
  allocateOrClampSwitchCustomerHold,
  computeCustomerSpendCapacity,
} from "../hold-clamping.ts";

function makeWallet(overrides: Partial<WalletRow> = {}): WalletRow {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    billing_account_id: "00000000-0000-4000-8000-000000000002",
    currency: "USD",
    policy: "GIFT_FIRST",
    available_atoms: 311223439999999931n,
    reserved_atoms: 0n,
    spent_atoms: 0n,
    expired_atoms: 0n,
    debt_atoms: 0n,
    credit_limit_atoms: 0n,
    credit_reserved_atoms: 0n,
    credit_policy_version: 0n,
    manual_frozen: false,
    evidence_disputed: false,
    freeze_reason: null,
    dirty: false,
    ...overrides,
  };
}

function makeLot(overrides: Partial<LotRow> = {}): LotRow {
  return {
    id: crypto.randomUUID(),
    wallet_id: "00000000-0000-4000-8000-000000000001",
    kind: "GRANT",
    priority: 100,
    models: ["MiniMax-M4"],
    operations: ["chat", "responses", "messages", "gemini"],
    expires_at_ms: null,
    expiry_deadline_ms: null,
    created_at_ms: 0,
    issued_atoms: 311223439999999931n,
    available_atoms: 311223439999999931n,
    reserved_atoms: 0n,
    spent_atoms: 0n,
    expired_atoms: 0n,
    enterprise_allocation_id: null,
    dirty: false,
    ...overrides,
  };
}

function makeKeySpend(limit: bigint, spent = 0n, reserved = 0n): KeySpendRow {
  return {
    id: "00000000-0000-4000-8000-000000000003",
    billing_account_id: "00000000-0000-4000-8000-000000000002",
    spend_limit_atoms: limit,
    spend_limit_window: "LIFETIME",
    window_changed_at_ms: 0,
    current: { start_ms: 0, spent_atoms: spent },
    monthly: { start_ms: 0, spent_atoms: 0n },
    lifetime: { start_ms: 0, spent_atoms: spent },
    reserved_atoms: reserved,
    dirty: false,
  };
}

test("allocateOrClampCustomerHold skips clamping when full quote fits and clamps strictly to eligible lots on shortfall", () => {
  const wallet = makeWallet({ available_atoms: 1308581059449410013n });
  const m4Lot = makeLot({
    models: ["MiniMax-M4"],
    available_atoms: 311223439999999931n,
  });
  const otherLot = makeLot({
    models: ["deepseek-flash", "MiniMax-M3.1-Flash"],
    operations: [],
    available_atoms: 997357619449410082n,
  });

  let clampInvoked = false;
  const fits = allocateOrClampCustomerHold({
    wallet,
    lots: [m4Lot, otherLot],
    model: "MiniMax-M4",
    operation: "messages",
    enterprise: false,
    keySpendRow: null,
    customerAtoms: 100_000n,
    supplierAtoms: 50_000n,
    clamp: () => {
      clampInvoked = true;
      return null;
    },
  });
  expect(fits.ok).toBe(true);
  expect(clampInvoked).toBe(false);

  let seenBudget = 0n;
  const clamped = allocateOrClampCustomerHold({
    wallet,
    lots: [m4Lot, otherLot],
    model: "MiniMax-M4",
    operation: "messages",
    enterprise: false,
    keySpendRow: null,
    customerAtoms: 317440000000000052n,
    supplierAtoms: 2560000000000000000n,
    clamp: (maxAtoms) => {
      seenBudget = maxAtoms;
      return {
        clamped: true,
        output_bound: 125493,
        customer_atoms: "311222640000000051",
        supplier_atoms: "2509860000000000000",
      };
    },
  });
  expect(seenBudget).toBe(311223439999999931n);
  expect(clamped).toMatchObject({
    ok: true,
    effectiveOutputBound: 125493,
    customerAtoms: 311222640000000051n,
    supplierAtoms: 2509860000000000000n,
    creditPart: 0n,
    fundedPart: 311222640000000051n,
  });
});

test("allocateOrClampCustomerHold enforces tightest limit across credit, key spend limit, enterprise isolation, and rejects unsafe clamp output", () => {
  const wallet = makeWallet({
    available_atoms: 1000n,
    credit_limit_atoms: 500n,
    debt_atoms: 0n,
  });
  const lot = makeLot({ available_atoms: 1000n });
  const key = makeKeySpend(1200n, 300n, 200n);

  const cap = computeCustomerSpendCapacity({
    wallet,
    lots: [lot],
    model: "MiniMax-M4",
    operation: "messages",
    enterprise: false,
    keySpendRow: key,
  });
  expect(cap.eligibleLotsAtoms).toBe(1000n);
  expect(cap.creditHeadroom).toBe(500n);
  expect(cap.keyHeadroom).toBe(700n);
  expect(cap.maxCustomerAtoms).toBe(700n);

  const indebtedCap = computeCustomerSpendCapacity({
    wallet: makeWallet({ available_atoms: 1000n, credit_limit_atoms: 500n, debt_atoms: 100n }),
    lots: [lot],
    model: "MiniMax-M4",
    operation: "messages",
    enterprise: false,
    keySpendRow: null,
  });
  expect(indebtedCap.creditHeadroom).toBe(0n);
  expect(indebtedCap.walletCapacity).toBe(1000n);

  const entCap = computeCustomerSpendCapacity({
    wallet,
    lots: [lot],
    model: "MiniMax-M4",
    operation: "messages",
    enterprise: true,
    keySpendRow: null,
  });
  expect(entCap.creditHeadroom).toBe(0n);
  expect(entCap.maxCustomerAtoms).toBe(1000n);

  const rejectedUnsafe = allocateOrClampCustomerHold({
    wallet,
    lots: [lot],
    model: "MiniMax-M4",
    operation: "messages",
    enterprise: false,
    keySpendRow: key,
    customerAtoms: 900n,
    supplierAtoms: 500n,
    clamp: () => ({
      clamped: true,
      output_bound: 800,
      customer_atoms: "701",
      supplier_atoms: "400",
    }),
  });
  expect(rejectedUnsafe).toEqual({
    ok: false,
    code: "key_spend_limit_exceeded",
    message: "API key spend limit exceeded",
  });

  const rejectedHint = allocateOrClampCustomerHold({
    wallet: makeWallet({ available_atoms: 100n }),
    lots: [makeLot({ available_atoms: 100n })],
    model: "MiniMax-M4",
    operation: "messages",
    enterprise: false,
    keySpendRow: null,
    customerAtoms: 900n,
    supplierAtoms: 500n,
    clamp: () => ({
      clamped: false,
      affordable_output_tokens: 120,
      requested_output_tokens: 128000,
      minimum_output_tokens: 512,
      covers_input: true,
    }),
  });
  expect(rejectedHint).toEqual({
    ok: false,
    code: "insufficient_balance",
    message:
      "Insufficient wallet balance and credit limit: requested up to 128000 output tokens, current balance can afford at most 120 output tokens (minimum required: 512)",
  });

  const rejectedInput = allocateOrClampCustomerHold({
    wallet: makeWallet({ available_atoms: 10n }),
    lots: [makeLot({ available_atoms: 10n })],
    model: "MiniMax-M4",
    operation: "messages",
    enterprise: false,
    keySpendRow: null,
    customerAtoms: 900n,
    supplierAtoms: 500n,
    clamp: () => ({
      clamped: false,
      affordable_output_tokens: 0,
      requested_output_tokens: 128000,
      minimum_output_tokens: 512,
      covers_input: false,
    }),
  });
  expect(rejectedInput).toEqual({
    ok: false,
    code: "insufficient_balance",
    message:
      "Insufficient wallet balance and credit limit: current balance cannot cover the request before output",
  });
});

test("allocateOrClampSwitchCustomerHold clamps backup top-up monotonically with zero extra charge when wallet is empty", () => {
  const wallet = makeWallet({ available_atoms: 0n, reserved_atoms: 500n });
  const emptyLot = makeLot({ available_atoms: 0n, reserved_atoms: 500n });
  let seenBudget = 0n;
  const switched = allocateOrClampSwitchCustomerHold({
    wallet,
    lots: [emptyLot],
    model: "MiniMax-M4",
    operation: "messages",
    enterprise: false,
    keySpendRow: makeKeySpend(400n, 0n, 500n),
    switchingModel: false,
    heldAtoms: 500n,
    creditAtoms: 0n,
    keyReservedAtoms: 500n,
    nextHeldAtoms: 800n,
    nextSupplierAtoms: 700n,
    clamp: (maxAtoms) => {
      seenBudget = maxAtoms;
      return {
        clamped: true,
        output_bound: 600,
        customer_atoms: "490",
        supplier_atoms: "420",
      };
    },
  });
  expect(seenBudget).toBe(500n);
  expect(switched).toEqual({
    ok: true,
    addPlan: [],
    addCredit: 0n,
    addFunded: 0n,
    nextHeldAtoms: 500n,
    keyReservationDelta: 0n,
    nextSupplierAtoms: 420n,
    effectiveOutputBound: 600,
  });
});

test("allocateOrClampCustomerHold supports enterprise clamping and reports tighter bottleneck error code when both wallet and key fail", () => {
  const entLot = makeLot({
    available_atoms: 600n,
    enterprise_allocation_id: crypto.randomUUID(),
  });
  const entRes = allocateOrClampCustomerHold({
    wallet: makeWallet({ available_atoms: 600n, credit_limit_atoms: 5000n }),
    lots: [entLot],
    model: "MiniMax-M4",
    operation: "messages",
    enterprise: true,
    keySpendRow: null,
    customerAtoms: 1000n,
    supplierAtoms: 500n,
    clamp: (maxAtoms) => {
      expect(maxAtoms).toBe(600n);
      return {
        clamped: true,
        output_bound: 600,
        customer_atoms: "600",
        supplier_atoms: "300",
      };
    },
  });
  expect(entRes).toMatchObject({
    ok: true,
    effectiveOutputBound: 600,
    customerAtoms: 600n,
    supplierAtoms: 300n,
    creditPart: 0n,
    fundedPart: 600n,
  });

  const dualFail = allocateOrClampCustomerHold({
    wallet: makeWallet({ available_atoms: 500n }),
    lots: [makeLot({ available_atoms: 500n })],
    model: "MiniMax-M4",
    operation: "messages",
    enterprise: false,
    keySpendRow: makeKeySpend(100n, 0n, 0n),
    customerAtoms: 1000n,
    supplierAtoms: 500n,
    clamp: (maxAtoms) => {
      expect(maxAtoms).toBe(100n);
      return {
        clamped: false,
        affordable_output_tokens: 100,
        requested_output_tokens: 1000,
        minimum_output_tokens: 512,
        covers_input: true,
      };
    },
  });
  expect(dualFail).toEqual({
    ok: false,
    code: "key_spend_limit_exceeded",
    message:
      "API key spend limit exceeded: requested up to 1000 output tokens, current balance can afford at most 100 output tokens (minimum required: 512)",
  });
});

test("allocateOrClampSwitchCustomerHold handles switchingModel clamping and reports tighter wallet error on dual bottleneck", () => {
  const nextModelLot = makeLot({ models: ["claude-sonnet"], available_atoms: 700n });
  let seenBudget = 0n;
  const switched = allocateOrClampSwitchCustomerHold({
    wallet: makeWallet({ available_atoms: 700n, reserved_atoms: 0n }),
    lots: [nextModelLot],
    model: "claude-sonnet",
    operation: "messages",
    enterprise: false,
    keySpendRow: makeKeySpend(1000n, 100n, 400n),
    switchingModel: true,
    heldAtoms: 400n,
    creditAtoms: 0n,
    keyReservedAtoms: 400n,
    nextHeldAtoms: 1200n,
    nextSupplierAtoms: 600n,
    clamp: (maxAtoms) => {
      seenBudget = maxAtoms;
      return {
        clamped: true,
        output_bound: 700,
        customer_atoms: "700",
        supplier_atoms: "350",
      };
    },
  });
  expect(seenBudget).toBe(700n);
  expect(switched).toMatchObject({
    ok: true,
    addCredit: 0n,
    addFunded: 700n,
    nextHeldAtoms: 700n,
    keyReservationDelta: 300n,
    nextSupplierAtoms: 350n,
    effectiveOutputBound: 700,
  });

  const dualFail = allocateOrClampSwitchCustomerHold({
    wallet: makeWallet({ available_atoms: 100n, reserved_atoms: 0n }),
    lots: [makeLot({ models: ["claude-sonnet"], available_atoms: 100n })],
    model: "claude-sonnet",
    operation: "messages",
    enterprise: false,
    keySpendRow: makeKeySpend(400n, 0n, 200n),
    switchingModel: true,
    heldAtoms: 200n,
    creditAtoms: 0n,
    keyReservedAtoms: 200n,
    nextHeldAtoms: 1200n,
    nextSupplierAtoms: 600n,
    clamp: (maxAtoms) => {
      expect(maxAtoms).toBe(100n);
      return {
        clamped: false,
        affordable_output_tokens: 100,
        requested_output_tokens: 1200,
        minimum_output_tokens: 512,
        covers_input: true,
      };
    },
  });
  expect(dualFail).toEqual({
    ok: false,
    code: "insufficient_balance",
    message:
      "Insufficient balance for fallback route top-up: requested up to 1200 output tokens, current balance can afford at most 100 output tokens (minimum required: 512)",
  });
});

test("symptom: credit limit bypasses model-restricted grants when target model has zero eligible balance", () => {
  const wallet = makeWallet({ available_atoms: 997n, credit_limit_atoms: 1000n });
  const otherModelGrant = makeLot({
    kind: "GRANT",
    models: ["deepseek-flash"],
    available_atoms: 997n,
  });

  const cap = computeCustomerSpendCapacity({
    wallet,
    lots: [otherModelGrant],
    model: "MiniMax-M4",
    operation: "messages",
    enterprise: false,
  });
  expect(cap.eligibleLotsAtoms).toBe(0n);
  expect(cap.creditHeadroom).toBe(0n);
  expect(cap.walletCapacity).toBe(0n);

  const rejected = allocateOrClampCustomerHold({
    wallet,
    lots: [otherModelGrant],
    model: "MiniMax-M4",
    operation: "messages",
    enterprise: false,
    keySpendRow: null,
    customerAtoms: 317n,
    supplierAtoms: 200n,
    clamp: undefined,
  });
  expect(rejected).toEqual({
    ok: false,
    code: "insufficient_balance",
    message:
      "Insufficient eligible balance for this model; credit limit requires positive eligible balance",
  });

  const positiveLot = makeLot({
    kind: "GRANT",
    models: ["MiniMax-M4"],
    available_atoms: 38n,
  });
  const buffered = allocateOrClampCustomerHold({
    wallet: makeWallet({ available_atoms: 1035n, credit_limit_atoms: 1000n }),
    lots: [otherModelGrant, positiveLot],
    model: "MiniMax-M4",
    operation: "messages",
    enterprise: false,
    keySpendRow: null,
    customerAtoms: 317n,
    supplierAtoms: 200n,
    clamp: undefined,
  });
  expect(buffered).toMatchObject({
    ok: true,
    fundedPart: 38n,
    creditPart: 279n,
    customerAtoms: 317n,
  });

  const exceedsBuffer = allocateOrClampCustomerHold({
    wallet: makeWallet({ available_atoms: 1035n, credit_limit_atoms: 1000n }),
    lots: [otherModelGrant, positiveLot],
    model: "MiniMax-M4",
    operation: "messages",
    enterprise: false,
    keySpendRow: null,
    customerAtoms: 1200n,
    supplierAtoms: 600n,
    clamp: undefined,
  });
  expect(exceedsBuffer).toEqual({
    ok: false,
    code: "insufficient_balance",
    message: "Insufficient wallet balance and credit limit",
  });
});

test("symptom: same-model failover preserves prior funded eligibility while cross-model failover blocks pure credit on unfunded model", () => {
  const wallet = makeWallet({
    available_atoms: 0n,
    reserved_atoms: 50n,
    credit_limit_atoms: 500n,
    credit_reserved_atoms: 100n,
  });
  const sameModelTopUp = allocateOrClampSwitchCustomerHold({
    wallet,
    lots: [],
    model: "MiniMax-M4",
    operation: "messages",
    enterprise: false,
    keySpendRow: null,
    switchingModel: false,
    heldAtoms: 150n,
    creditAtoms: 100n,
    keyReservedAtoms: 0n,
    nextHeldAtoms: 250n,
    nextSupplierAtoms: 200n,
    clamp: undefined,
  });
  expect(sameModelTopUp).toMatchObject({
    ok: true,
    addFunded: 0n,
    addCredit: 100n,
    nextHeldAtoms: 250n,
  });

  const crossModelUnfunded = allocateOrClampSwitchCustomerHold({
    wallet: makeWallet({ available_atoms: 997n, credit_limit_atoms: 1000n }),
    lots: [makeLot({ kind: "GRANT", models: ["deepseek-flash"], available_atoms: 997n })],
    model: "MiniMax-M4",
    operation: "messages",
    enterprise: false,
    keySpendRow: null,
    switchingModel: true,
    heldAtoms: 100n,
    creditAtoms: 0n,
    keyReservedAtoms: 0n,
    nextHeldAtoms: 300n,
    nextSupplierAtoms: 200n,
    clamp: undefined,
  });
  expect(crossModelUnfunded).toEqual({
    ok: false,
    code: "insufficient_balance",
    message:
      "Insufficient eligible balance for this model; credit limit requires positive eligible balance",
  });
});
