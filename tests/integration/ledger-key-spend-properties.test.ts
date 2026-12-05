import { expect, test } from "bun:test";
import type { SQL } from "bun";
import { getApiKeySpend, resetApiKeySpend, type SpendLimitWindow } from "@gateway/ledger";
import { createOutputBudgetClamper } from "../../apps/gateway/src/inference/output-clamping.ts";
import { withLedgerDb, seedFixture } from "./ledger-fixture.ts";

test("symptom: removing a key cap lets fallback overflow its outstanding reservation", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const max = 10n ** 38n - 1n;
    const wallet = { billing_account_id: f.billingAccount.id, currency: "PTS" };
    const keyFields = {
      billing_account_id: f.billingAccount.id,
      name: "fallback-removed-cap",
      verifier: "v-fallback-removed-cap",
      prefix: "stg_removed_cap",
    };
    const key = await f.catalog.upsertApiKey({ ...keyFields, spend_limit_atoms: String(max) });
    await f.ledger.creditWallet({
      ...wallet,
      kind: "CASH",
      external_ref: "fallback-key-cash",
      amount_atoms: String(max),
    });
    await f.ledger.configureWalletCredit({
      ...wallet,
      expected_version: "0",
      credit_limit_atoms: "10",
    });
    const first = crypto.randomUUID();
    const request = crypto.randomUUID();
    for (const [id, attempt, atoms] of [
      [crypto.randomUUID(), crypto.randomUUID(), max - 80n],
      [request, first, 60n],
    ] as const) {
      expect(
        await f.ledger.acquireHold({
          ...wallet,
          request_id: id,
          attempt_id: attempt,
          api_key_id: key.id,
          operation: "chat",
          model: "gpt-4o",
          idempotency_key: null,
          fingerprint: "fallback-key-storage-bound",
          customer_atoms: String(atoms),
          supplier_account_id: f.accountA.id,
          supplier_channel_id: f.channelA.id,
          supplier_currency: "USD",
          supplier_atoms: "31",
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        }),
      ).toMatchObject({ ok: true, credit_atoms: "0" });
    }
    const switchTo = (amount: string, clamp = false) =>
      f.ledger.switchSupplierAttempt({
        request_id: request,
        failed_attempt_id: first,
        failed_outcome: "FAILED",
        next_attempt_id: crypto.randomUUID(),
        next_account_id: f.accountB.id,
        next_channel_id: f.channelB.id,
        next_currency: "USD",
        next_supplier_atoms: "73",
        required_customer_atoms: amount,
        ...(clamp
          ? {
              clamp_to_budget: createOutputBudgetClamper({
                operation: "chat",
                body: { max_tokens: Number(amount) },
                requestedOutputBound: Number(amount),
                minClampedOutputTokens: 1,
                originalSupplierAtoms: 73n,
                quoteForBound: (bound) => ({ customerAtoms: String(bound), supplierAtoms: "73" }),
              })!,
            }
          : {}),
      });
    expect(await switchTo("81")).toMatchObject({ ok: false, code: "key_spend_limit_exceeded" });
    await f.catalog.upsertApiKey({ ...keyFields, id: key.id, spend_limit_atoms: null });
    expect(await getApiKeySpend(db, key.id)).toMatchObject({
      spend_limit_atoms: null,
      reserved_atoms: String(max - 20n),
    });
    const before = await f.ledger.getWallet(f.billingAccount.id, "PTS");
    expect(await switchTo("81")).toMatchObject({ ok: false, code: "invalid_amount" });
    expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toEqual(before);
    expect(await getApiKeySpend(db, key.id)).toMatchObject({ reserved_atoms: String(max - 20n) });
    expect((await f.ledger.getSupplierBalance(f.accountB.id, "USD")).reserved_atoms).toBe("0");
    expect(await switchTo("81", true)).toMatchObject({
      ok: true,
      held_atoms: "80",
      effective_output_bound: 80,
    });
    expect(await getApiKeySpend(db, key.id)).toMatchObject({ reserved_atoms: String(max) });
    expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 2 });
  }));

test.each([49, 50, 51])(
  "property: supplier-switch top-up of %i atoms honors an API key cap activated after admission",
  (delta) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const keyFields = {
        billing_account_id: f.billingAccount.id,
        name: "fallback-spend",
        verifier: "v-fallback-spend",
        prefix: "stg_fallback",
      };
      const key = await f.catalog.upsertApiKey(keyFields);
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "fallback-cap-funds",
        amount_atoms: "500",
        kind: "CASH",
      });

      const requestId = crypto.randomUUID();
      const initialAttempt = crypto.randomUUID();
      const reserved = await f.ledger.acquireHold({
        request_id: requestId,
        attempt_id: initialAttempt,
        billing_account_id: f.billingAccount.id,
        api_key_id: key.id,
        currency: "PTS",
        operation: "chat",
        model: "gpt-4o",
        idempotency_key: null,
        fingerprint: "fallback-cap",
        customer_atoms: "100",
        supplier_account_id: f.accountA.id,
        supplier_channel_id: f.channelA.id,
        supplier_currency: "USD",
        supplier_atoms: "31",
        expires_at: new Date(Date.now() + 30_000).toISOString(),
      });
      expect(reserved).toMatchObject({ ok: true, held_atoms: "100" });
      await f.catalog.upsertApiKey({ ...keyFields, id: key.id, spend_limit_atoms: "50" });
      expect(await getApiKeySpend(db, key.id)).toMatchObject({
        spend_limit_atoms: "50",
        reserved_atoms: "0",
        remaining_atoms: "50",
      });

      const switched = await f.ledger.switchSupplierAttempt({
        request_id: requestId,
        failed_attempt_id: initialAttempt,
        failed_outcome: "FAILED",
        next_attempt_id: crypto.randomUUID(),
        next_account_id: f.accountB.id,
        next_channel_id: f.channelB.id,
        next_currency: "USD",
        next_supplier_atoms: "37",
        required_customer_atoms: String(100 + delta),
      });

      if (delta <= 50) {
        expect(switched).toMatchObject({ ok: true, held_atoms: String(100 + delta) });
        expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
          available_atoms: String(400 - delta),
          reserved_atoms: String(100 + delta),
        });
        expect(await f.ledger.getSupplierBalance(f.accountA.id, "USD")).toMatchObject({
          reserved_atoms: "0",
        });
        expect(await f.ledger.getSupplierBalance(f.accountB.id, "USD")).toMatchObject({
          reserved_atoms: "37",
        });
        expect(await resetApiKeySpend(db, key.id)).toMatchObject({
          spent_atoms: "0",
          reserved_atoms: String(delta),
          remaining_atoms: String(50 - delta),
        });
      } else {
        expect(switched).toMatchObject({ ok: false, code: "key_spend_limit_exceeded" });
        expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
          available_atoms: "400",
          reserved_atoms: "100",
        });
        expect(await f.ledger.getSupplierBalance(f.accountA.id, "USD")).toMatchObject({
          reserved_atoms: "31",
        });
        expect(await f.ledger.getSupplierBalance(f.accountB.id, "USD")).toMatchObject({
          reserved_atoms: "0",
        });
      }
      expect(await f.ledger.releaseHold(requestId)).toBe(true);
      expect(await getApiKeySpend(db, key.id)).toMatchObject({
        reserved_atoms: "0",
        remaining_atoms: "50",
      });
      expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
        available_atoms: "500",
        reserved_atoms: "0",
      });
      expect(await f.ledger.auditConservation()).toMatchObject({
        ok: true,
        open_holds: 0,
        unknown_holds: 0,
      });
    }),
);

const TWO_MONTHS = 62;

async function seedCappedKey(db: SQL) {
  const f = await seedFixture(db);
  const keyFields = {
    billing_account_id: f.billingAccount.id,
    name: "changing-cap",
    verifier: "v-changing-cap",
    prefix: "stg_changing",
  };
  const key = await f.catalog.upsertApiKey(keyFields);
  await f.ledger.creditWallet({
    billing_account_id: f.billingAccount.id,
    currency: "PTS",
    external_ref: "changing-cap-funds",
    amount_atoms: "1000",
    kind: "CASH",
  });
  const acquire = async (customerAtoms: string) => {
    const requestId = crypto.randomUUID();
    const attemptId = crypto.randomUUID();
    const result = await f.ledger.acquireHold({
      request_id: requestId,
      attempt_id: attemptId,
      billing_account_id: f.billingAccount.id,
      api_key_id: key.id,
      currency: "PTS",
      operation: "chat",
      model: "gpt-4o",
      idempotency_key: null,
      fingerprint: "changing-cap",
      customer_atoms: customerAtoms,
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: "USD",
      supplier_atoms: "100",
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    });
    return { requestId, attemptId, result };
  };
  const hold = async (customerAtoms: string) => {
    const held = await acquire(customerAtoms);
    expect(held.result).toMatchObject({ ok: true });
    return held;
  };
  const settle = async (
    { requestId, attemptId }: { requestId: string; attemptId: string },
    customerAtoms: string,
  ) => {
    const settled = await f.ledger.commitTerminal({
      request_id: requestId,
      selected_attempt_id: attemptId,
      channel_id: f.channelA.id,
      billing_price_id: f.flatBillingPrice.id,
      cost_version_id: f.costPrice.id,
      usage: { input_tokens: customerAtoms, output_tokens: "0" },
      billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
      billing_basis: "PROVIDER_USAGE",
      supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
      supplier_currency: "USD",
    });
    if (!settled.ok) throw new Error(`Settlement failed: ${settled.code}`);
    return settled.charge_id!;
  };
  return {
    f,
    keyId: key.id,
    acquire,
    hold,
    settle,
    charge: async (customerAtoms: string) => settle(await hold(customerAtoms), customerAtoms),
    refund: (chargeId: string) =>
      f.ledger.refundCharge({
        charge_id: chargeId,
        external_ref: `refund-${chargeId}`,
        amount_atoms: "30",
        reason: "test",
      }),
    adjust: (chargeId: string) =>
      f.ledger.adjustCharge({
        charge_id: chargeId,
        external_ref: `adjust-${chargeId}`,
        delta_atoms: "20",
        reason: "test",
      }),
    setCap: (limit: string | null, window?: SpendLimitWindow) =>
      f.catalog.upsertApiKey({
        ...keyFields,
        id: key.id,
        spend_limit_atoms: limit,
        ...(window ? { spend_limit_window: window } : {}),
      }),
    reset: () => resetApiKeySpend(db, key.id),
    elapse: async (days: number) => {
      await db`
        UPDATE public.billing_holds SET created_at = created_at - make_interval(days => ${days})
        WHERE api_key_id = ${key.id}
      `;
      await db`
        UPDATE public.api_keys SET
          spend_window_start = spend_window_start - make_interval(days => ${days}),
          spend_window_changed_at = spend_window_changed_at - make_interval(days => ${days}),
          monthly_window_start = monthly_window_start - make_interval(days => ${days}),
          lifetime_window_start = lifetime_window_start - make_interval(days => ${days})
        WHERE id = ${key.id}
      `;
    },
    spend: () => getApiKeySpend(db, key.id),
  };
}

test("symptom: refunding a charge made before a Key cap was activated frees budget it never used", () =>
  withLedgerDb(async (db) => {
    const { acquire, charge, refund, setCap, spend } = await seedCappedKey(db);
    const beforeCap = await charge("40");
    await setCap("100");
    const afterCap = await charge("70");
    expect(await spend()).toMatchObject({ spent_atoms: "70" });

    await refund(beforeCap);
    expect(await spend()).toMatchObject({ spent_atoms: "70", remaining_atoms: "30" });
    expect((await acquire("31")).result).toMatchObject({
      ok: false,
      code: "key_spend_limit_exceeded",
    });

    await refund(afterCap);
    expect(await spend()).toMatchObject({ spent_atoms: "40", remaining_atoms: "60" });
    expect((await acquire("31")).result).toMatchObject({ ok: true });

    await setCap("200");
    expect(await spend()).toMatchObject({
      spent_atoms: "40",
      reserved_atoms: "31",
      remaining_atoms: "129",
    });
  }));

test("symptom: removing and restoring a Key cap clears the amount already used", () =>
  withLedgerDb(async (db) => {
    const { acquire, charge, setCap, spend } = await seedCappedKey(db);
    await setCap("100");
    await charge("70");
    await setCap(null);
    await setCap("100");

    expect(await spend()).toMatchObject({ spent_atoms: "70", remaining_atoms: "30" });
    expect((await acquire("31")).result).toMatchObject({
      ok: false,
      code: "key_spend_limit_exceeded",
    });
    expect((await acquire("30")).result).toMatchObject({ ok: true });
  }));

test("symptom: a charge settled while its Key cap is removed is missing when the cap returns", () =>
  withLedgerDb(async (db) => {
    const { hold, settle, setCap, spend } = await seedCappedKey(db);
    await setCap("100");
    const held = await hold("70");
    await setCap(null);
    await settle(held, "70");
    await setCap("100");

    expect(await spend()).toMatchObject({
      spent_atoms: "70",
      reserved_atoms: "0",
      remaining_atoms: "30",
    });
  }));

test.each([
  { operation: "refund" as const, spent: "40" },
  { operation: "adjust" as const, spent: "90" },
])(
  "symptom: a $operation made while a Key cap is removed is missing when the cap returns",
  ({ operation, spent }) =>
    withLedgerDb(async (db) => {
      const { charge, setCap, spend, ...operations } = await seedCappedKey(db);
      await setCap("100");
      const chargeId = await charge("70");
      await setCap(null);
      await operations[operation](chargeId);
      await setCap("100");

      expect(await spend()).toMatchObject({ spent_atoms: spent });
    }),
);

test.each([{ operation: "refund" as const }, { operation: "adjust" as const }])(
  "symptom: a $operation of a charge made without a Key cap changes the amount used before it",
  ({ operation }) =>
    withLedgerDb(async (db) => {
      const { charge, setCap, spend, ...operations } = await seedCappedKey(db);
      await setCap("100");
      await charge("70");
      await setCap(null);
      const uncapped = await charge("40");
      await setCap("100");
      await operations[operation](uncapped);

      expect(await spend()).toMatchObject({ spent_atoms: "70", remaining_atoms: "30" });
    }),
);

test("symptom: a charge held without a Key cap uses the budget of a cap set before settlement", () =>
  withLedgerDb(async (db) => {
    const { charge, hold, settle, setCap, spend } = await seedCappedKey(db);
    await setCap("100");
    await charge("70");
    await setCap(null);
    const held = await hold("40");
    await setCap("100");
    await settle(held, "40");

    expect(await spend()).toMatchObject({ spent_atoms: "70", remaining_atoms: "30" });
  }));

test.each([0, 1, 2, 3])(
  "symptom: an uncapped charge uses Key budget in the same SQL settlement batch at rotation %i",
  (rotation) =>
    withLedgerDb(async (db) => {
      const { f, hold, settle, setCap, spend } = await seedCappedKey(db);
      const uncounted = [await hold("40"), await hold("22")];
      await setCap("100");
      const counted = [await hold("30"), await hold("13")];
      const charges = [
        { held: uncounted[0]!, amount: "39" },
        { held: counted[0]!, amount: "30" },
        { held: uncounted[1]!, amount: "21" },
        { held: counted[1]!, amount: "11" },
      ];
      const order = [...charges.slice(rotation), ...charges.slice(0, rotation)];
      const ids = await Promise.all(order.map(({ held, amount }) => settle(held, amount)));
      expect(new Set(ids).size).toBe(4);
      const statements = await db`SELECT count(*)::int AS charges FROM public.billing_charges
      WHERE id=ANY(${ids}::uuid[]) GROUP BY xmin::text, cmin::text`;
      expect([...statements]).toEqual([{ charges: 4 }]);
      expect(await Promise.all(order.map(({ held, amount }) => settle(held, amount)))).toEqual(ids);

      expect(await spend()).toMatchObject({
        spent_atoms: "41",
        reserved_atoms: "0",
        remaining_atoms: "59",
      });
      expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
        available_atoms: "899",
        spent_atoms: "101",
        reserved_atoms: "0",
      });
      expect(await f.ledger.auditConservation()).toMatchObject({
        ok: true,
        open_holds: 0,
        unknown_holds: 0,
      });
    }),
);

test("symptom: a top-up made while a Key cap is removed lets later requests exceed the restored cap", () =>
  withLedgerDb(async (db) => {
    const { f, acquire, hold, setCap, spend } = await seedCappedKey(db);
    await setCap("200");
    const held = await hold("100");
    await setCap(null);
    expect(
      await f.ledger.switchSupplierAttempt({
        request_id: held.requestId,
        failed_attempt_id: held.attemptId,
        failed_outcome: "FAILED",
        next_attempt_id: crypto.randomUUID(),
        next_account_id: f.accountB.id,
        next_channel_id: f.channelB.id,
        next_currency: "USD",
        next_supplier_atoms: "37",
        required_customer_atoms: "130",
      }),
    ).toMatchObject({ ok: true, held_atoms: "130" });
    await setCap("150");

    expect(await spend()).toMatchObject({ reserved_atoms: "130", remaining_atoms: "20" });
    expect((await acquire("21")).result).toMatchObject({
      ok: false,
      code: "key_spend_limit_exceeded",
    });
    expect((await acquire("20")).result).toMatchObject({ ok: true });
    expect(await f.ledger.releaseHold(held.requestId)).toBe(true);
    expect(await spend()).toMatchObject({ reserved_atoms: "20" });
    expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
  }));

test.each([{ window: "DAILY" as const }, { window: "MONTHLY" as const }])(
  "symptom: changing a lifetime Key cap to $window clears the amount already used",
  ({ window }) =>
    withLedgerDb(async (db) => {
      const { acquire, charge, elapse, refund, setCap, spend } = await seedCappedKey(db);
      await setCap("100", "LIFETIME");
      const chargeId = await charge("70");
      await elapse(TWO_MONTHS);
      expect(await spend()).toMatchObject({ spent_atoms: "70" });

      await setCap("100", window);
      expect(await spend()).toMatchObject({ spent_atoms: "70", remaining_atoms: "30" });
      expect((await acquire("31")).result).toMatchObject({
        ok: false,
        code: "key_spend_limit_exceeded",
      });

      await refund(chargeId);
      expect(await spend()).toMatchObject({ spent_atoms: "40", remaining_atoms: "60" });
      expect((await acquire("31")).result).toMatchObject({ ok: true });
    }),
);

test.each([{ window: "DAILY" as const }, { window: "MONTHLY" as const }])(
  "symptom: a Key changed to $window loses its lifetime total when changed back later",
  ({ window }) =>
    withLedgerDb(async (db) => {
      const { acquire, charge, elapse, refund, setCap, spend } = await seedCappedKey(db);
      await setCap("100", "LIFETIME");
      const chargeId = await charge("70");
      await elapse(TWO_MONTHS);
      await setCap("100", window);
      await elapse(TWO_MONTHS);
      expect(await spend()).toMatchObject({ spent_atoms: "0", remaining_atoms: "100" });
      await charge("20");
      expect(await spend()).toMatchObject({ spent_atoms: "20", remaining_atoms: "80" });

      await refund(chargeId);
      expect(await spend()).toMatchObject({ spent_atoms: "20", remaining_atoms: "80" });
      await setCap("100", "LIFETIME");
      expect(await spend()).toMatchObject({ spent_atoms: "60", remaining_atoms: "40" });
      expect((await acquire("41")).result).toMatchObject({
        ok: false,
        code: "key_spend_limit_exceeded",
      });
      expect((await acquire("40")).result).toMatchObject({ ok: true });
    }),
);

test("symptom: a Key changed from MONTHLY to DAILY loses the month's total when changed back a day later", () =>
  withLedgerDb(async (db) => {
    const { charge, elapse, setCap, spend } = await seedCappedKey(db);
    await setCap("100", "MONTHLY");
    await charge("70");
    await setCap("100", "DAILY");
    expect(await spend()).toMatchObject({ spent_atoms: "70" });
    await elapse(1);
    await charge("20");
    expect(await spend()).toMatchObject({ spent_atoms: "20" });

    const yesterdayIsThisMonth = new Date().getUTCDate() > 1;
    await setCap("100", "MONTHLY");
    expect(await spend()).toMatchObject({ spent_atoms: yesterdayIsThisMonth ? "90" : "20" });
  }));

test("property: charges after a new month begins add up in the stored monthly total", () =>
  withLedgerDb(async (db) => {
    const { keyId, charge, elapse, setCap } = await seedCappedKey(db);
    await setCap("100", "DAILY");
    await charge("70");
    await elapse(TWO_MONTHS);
    await charge("30");
    await charge("20");
    const [stored] = await db`
      SELECT monthly_spent_atoms::text AS monthly, lifetime_spent_atoms::text AS lifetime
      FROM public.api_keys WHERE id = ${keyId}
    `;
    expect(stored).toMatchObject({ monthly: "50", lifetime: "120" });
  }));

test("symptom: removing a Key cap without naming its window changes how the window rolls over", () =>
  withLedgerDb(async (db) => {
    const { charge, elapse, setCap, spend } = await seedCappedKey(db);
    await setCap("100", "MONTHLY");
    await charge("70");
    await elapse(TWO_MONTHS);
    await charge("20");
    expect(await spend()).toMatchObject({ spent_atoms: "20" });

    await setCap(null);
    expect(await spend()).toMatchObject({ spend_limit_window: "MONTHLY", spent_atoms: "20" });
    await setCap("100", "MONTHLY");
    expect(await spend()).toMatchObject({ spent_atoms: "20", remaining_atoms: "80" });

    await setCap(null);
    await elapse(TWO_MONTHS);
    expect(await spend()).toMatchObject({ spent_atoms: "0" });
  }));

test("property: an explicit reset clears every Key window, including the lifetime total", () =>
  withLedgerDb(async (db) => {
    const { charge, elapse, refund, reset, setCap, spend } = await seedCappedKey(db);
    await setCap("100", "LIFETIME");
    const chargeId = await charge("70");
    await elapse(TWO_MONTHS);
    await setCap("100", "DAILY");
    await reset();
    expect(await spend()).toMatchObject({ spent_atoms: "0" });
    await charge("20");
    await refund(chargeId);

    for (const window of ["DAILY", "MONTHLY", "LIFETIME", "DAILY"] as const) {
      await setCap("100", window);
      expect(await spend(), window).toMatchObject({ spent_atoms: "20", remaining_atoms: "80" });
    }
    await elapse(TWO_MONTHS);
    expect(await spend()).toMatchObject({ spent_atoms: "0" });
    await setCap("100", "LIFETIME");
    expect(await spend()).toMatchObject({ spent_atoms: "20", remaining_atoms: "80" });
  }));

test("property: a Key window change that waits for the Key row is dated after the wait", () =>
  withLedgerDb(async (db) => {
    const { keyId, setCap } = await seedCappedKey(db);
    await setCap("100", "LIFETIME");
    let change: Promise<unknown> | undefined;
    let releasedAt = 0;
    try {
      await db.begin(async (tx) => {
        const [lock] = await tx`
          SELECT pg_backend_pid() AS pid FROM public.api_keys WHERE id = ${keyId} FOR UPDATE
        `;
        change = setCap("100", "DAILY");
        const deadline = performance.now() + 4000;
        let waiting = false;
        while (!waiting && performance.now() < deadline) {
          const [state] = await db`SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
            AND ${lock!.pid} = ANY(pg_blocking_pids(pid))
          ) AS waiting`;
          waiting = state?.waiting === true;
          if (!waiting) await Bun.sleep(10);
        }
        expect(waiting).toBe(true);
        const [clock] = await tx`
          SELECT floor(extract(epoch from clock_timestamp()) * 1000)::bigint AS ms
        `;
        releasedAt = Number(clock!.ms);
      });
    } finally {
      await change;
    }
    const [changed] = await db`
      SELECT spend_limit_window, (extract(epoch from spend_window_changed_at) * 1000)::bigint AS ms
      FROM public.api_keys WHERE id = ${keyId}
    `;
    expect(changed!.spend_limit_window).toBe("DAILY");
    expect(Number(changed!.ms)).toBeGreaterThanOrEqual(releasedAt);
  }));

test("symptom: an unlimited Key reports zero after charges and refunds have reached the ledger", () =>
  withLedgerDb(async (db) => {
    const { charge, refund, reset, setCap, spend } = await seedCappedKey(db);
    const chargeId = await charge("70");
    expect(await spend()).toMatchObject({
      spent_atoms: "70",
      reserved_atoms: "0",
      remaining_atoms: null,
    });
    await refund(chargeId);
    expect(await spend()).toMatchObject({ spent_atoms: "40", remaining_atoms: null });
    await reset();
    expect(await spend()).toMatchObject({ spent_atoms: "0", remaining_atoms: null });
    await charge("20");
    expect(await spend()).toMatchObject({ spent_atoms: "20", remaining_atoms: null });
    await setCap("100");
    expect(await spend()).toMatchObject({ spent_atoms: "0", remaining_atoms: "100" });
  }));
