import { expect, test } from "bun:test";
import { createLedgerEngine } from "@gateway/ledger";
import { createOutputBudgetClamper } from "../../apps/gateway/src/inference/output-clamping.ts";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

test("symptom: model-restricted grant or zero eligible balance allows pure credit calls on an unfunded model", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await f.ledger.configureWalletCredit({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      expected_version: "0",
      credit_limit_atoms: "1000",
    });
    await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      external_ref: "restricted-model-b-grant",
      amount_atoms: "5000",
      kind: "GRANT",
      models: ["model-b"],
      priority: 10,
    });
    const expires = new Date(Date.now() + 60_000).toISOString();

    const unfundedUnclamped = await f.ledger.acquireHold({
      request_id: crypto.randomUUID(),
      attempt_id: crypto.randomUUID(),
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      operation: "chat",
      model: "gpt-4o",
      idempotency_key: null,
      fingerprint: "",
      customer_atoms: "200",
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: "USD",
      supplier_atoms: "100",
      expires_at: expires,
    });
    expect(unfundedUnclamped).toMatchObject({
      ok: false,
      code: "insufficient_balance",
    });

    const observedMaxBudgets: bigint[] = [];
    const unfundedClamped = await f.ledger.acquireHold({
      request_id: crypto.randomUUID(),
      attempt_id: crypto.randomUUID(),
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      operation: "chat",
      model: "gpt-4o",
      idempotency_key: null,
      fingerprint: "",
      customer_atoms: "800",
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: "USD",
      supplier_atoms: "400",
      expires_at: expires,
      clamp_to_budget: (maxBudget) => {
        observedMaxBudgets.push(maxBudget);
        return {
          clamped: true,
          output_bound: 512,
          customer_atoms: "512",
          supplier_atoms: "256",
        };
      },
    });
    expect(unfundedClamped).toMatchObject({
      ok: false,
      code: "insufficient_balance",
    });
    expect(observedMaxBudgets).toEqual([0n]);

    const overCapFundedModel = await f.ledger.acquireHold({
      request_id: crypto.randomUUID(),
      attempt_id: crypto.randomUUID(),
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      operation: "chat",
      model: "model-b",
      idempotency_key: null,
      fingerprint: "",
      customer_atoms: "6001",
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: "USD",
      supplier_atoms: "100",
      expires_at: expires,
    });
    expect(overCapFundedModel).toMatchObject({
      ok: false,
      code: "insufficient_balance",
    });

    const bufferedReq = crypto.randomUUID();
    const bufferedModelB = await f.ledger.acquireHold({
      request_id: bufferedReq,
      attempt_id: crypto.randomUUID(),
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      operation: "chat",
      model: "model-b",
      idempotency_key: null,
      fingerprint: "",
      customer_atoms: "5200",
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: "USD",
      supplier_atoms: "100",
      expires_at: expires,
    });
    expect(bufferedModelB).toMatchObject({
      ok: true,
      held_atoms: "5200",
      credit_atoms: "200",
    });
    expect(await f.ledger.releaseHold(bufferedReq)).toBe(true);
    expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
      available_atoms: "5000",
      credit_reserved_atoms: "0",
      debt_atoms: "0",
    });
    expect((await f.ledger.auditConservation()).ok).toBe(true);
  }));

test.each([
  { contenders: 2, borrowed: 3 },
  { contenders: 5, borrowed: 19 },
  { contenders: 8, borrowed: 101 },
])(
  "symptom: $contenders separately funded models can simultaneously draw $borrowed atoms of wallet credit",
  ({ contenders, borrowed }) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const second = createLedgerEngine(db, { enableLeases: false });
      const billing = { billing_account_id: f.billingAccount.id, currency: "PTS" };
      const models = Array.from({ length: contenders }, (_, index) => `isolated-grant-${index}`);
      try {
        for (const model of models) {
          await f.ledger.creditWallet({
            ...billing,
            external_ref: model,
            amount_atoms: "1",
            kind: "GRANT",
            models: [model],
          });
        }
        await f.ledger.configureWalletCredit({
          ...billing,
          expected_version: "0",
          credit_limit_atoms: String(contenders * borrowed),
        });
        const hold = (model: string, amount = borrowed + 1) => ({
          ...billing,
          request_id: crypto.randomUUID(),
          attempt_id: crypto.randomUUID(),
          operation: "chat" as const,
          model,
          idempotency_key: null,
          fingerprint: "independently-funded-credit-race",
          customer_atoms: String(amount),
          supplier_account_id: f.accountA.id,
          supplier_channel_id: f.channelA.id,
          supplier_currency: "USD",
          supplier_atoms: "10",
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        });
        const inputs = models.map((model) => hold(model));
        const results = await Promise.all(
          inputs.map((input, index) => (index % 2 ? second : f.ledger).acquireHold(input)),
        );
        expect(results.filter((result) => result.ok)).toEqual([
          expect.objectContaining({ ok: true, credit_atoms: String(borrowed) }),
        ]);
        expect(results.filter((result) => !result.ok)).toEqual(
          Array.from({ length: contenders - 1 }, () =>
            expect.objectContaining({ code: "insufficient_balance" }),
          ),
        );
        const loser = inputs[results.findIndex((result) => !result.ok)]!;
        const winner = inputs[results.findIndex((result) => result.ok)]!;
        const funded = hold(loser.model, 1);
        expect(await second.acquireHold(funded)).toMatchObject({ ok: true, credit_atoms: "0" });
        expect(await second.releaseHold(funded.request_id)).toBe(true);
        expect(await f.ledger.releaseHold(winner.request_id)).toBe(true);
        const next = hold(loser.model);
        expect(await second.acquireHold(next)).toMatchObject({
          ok: true,
          credit_atoms: String(borrowed),
        });
        expect(await second.releaseHold(next.request_id)).toBe(true);
        expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
          available_atoms: String(contenders),
          reserved_atoms: "0",
          credit_reserved_atoms: "0",
        });
        expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
      } finally {
        await second.drain();
      }
    }),
);

test("symptom: unsettled debt allows further calls while another restricted grant remains positive", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await f.ledger.configureWalletCredit({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      expected_version: "0",
      credit_limit_atoms: "1000",
    });
    await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      external_ref: "grant-gpt-4o",
      amount_atoms: "100",
      kind: "GRANT",
      models: ["gpt-4o"],
      priority: 10,
    });
    await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      external_ref: "grant-other-model",
      amount_atoms: "5000",
      kind: "GRANT",
      models: ["other-model"],
      priority: 10,
    });
    const expires = new Date(Date.now() + 60_000).toISOString();

    const firstReq = crypto.randomUUID();
    const firstAtt = crypto.randomUUID();
    const firstHold = await f.ledger.acquireHold({
      request_id: firstReq,
      attempt_id: firstAtt,
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      operation: "chat",
      model: "gpt-4o",
      idempotency_key: null,
      fingerprint: "",
      customer_atoms: "250",
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: "USD",
      supplier_atoms: "100",
      expires_at: expires,
    });
    expect(firstHold).toMatchObject({
      ok: true,
      held_atoms: "250",
      credit_atoms: "150",
    });

    const settled = await f.ledger.commitTerminal({
      request_id: firstReq,
      billing_account_id: f.billingAccount.id,
      selected_attempt_id: firstAtt,
      channel_id: f.channelA.id,
      billing_price_id: f.flatBillingPrice.id,
      cost_version_id: f.costPrice.id,
      usage: { input_tokens: "250", output_tokens: "0" },
      billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
      billing_basis: "PROVIDER_USAGE",
      supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
      supplier_currency: "USD",
    });
    expect(settled).toMatchObject({ ok: true, customer_atoms: "250", debt_atoms: "150" });

    expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
      available_atoms: "5000",
      debt_atoms: "150",
      freeze_reason: null,
    });

    const secondGpt4o = await f.ledger.acquireHold({
      request_id: crypto.randomUUID(),
      attempt_id: crypto.randomUUID(),
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      operation: "chat",
      model: "gpt-4o",
      idempotency_key: null,
      fingerprint: "",
      customer_atoms: "50",
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: "USD",
      supplier_atoms: "50",
      expires_at: expires,
    });
    expect(secondGpt4o).toEqual({
      ok: false,
      code: "insufficient_balance",
      message: "Wallet has unsettled debt",
    });

    const blockedOtherModel = await f.ledger.acquireHold({
      request_id: crypto.randomUUID(),
      attempt_id: crypto.randomUUID(),
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      operation: "chat",
      model: "other-model",
      idempotency_key: null,
      fingerprint: "",
      customer_atoms: "50",
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: "USD",
      supplier_atoms: "50",
      expires_at: expires,
    });
    expect(blockedOtherModel).toEqual({
      ok: false,
      code: "insufficient_balance",
      message: "Wallet has unsettled debt",
    });

    await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      external_ref: "unrestricted-grant-cannot-repay-debt",
      amount_atoms: "1000",
      kind: "GRANT",
      priority: 10,
    });
    expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
      available_atoms: "6000",
      debt_atoms: "150",
    });
    expect(
      await f.ledger.acquireHold({
        request_id: crypto.randomUUID(),
        attempt_id: crypto.randomUUID(),
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        operation: "chat",
        model: "other-model",
        idempotency_key: null,
        fingerprint: "",
        customer_atoms: "50",
        supplier_account_id: f.accountA.id,
        supplier_channel_id: f.channelA.id,
        supplier_currency: "USD",
        supplier_atoms: "50",
        expires_at: expires,
      }),
    ).toEqual({
      ok: false,
      code: "insufficient_balance",
      message: "Wallet has unsettled debt",
    });

    await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      external_ref: "cash-repays-exact-debt",
      amount_atoms: "150",
      kind: "CASH",
    });
    expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
      available_atoms: "6000",
      debt_atoms: "0",
    });

    const recoveredReq = crypto.randomUUID();
    const recovered = await f.ledger.acquireHold({
      request_id: recoveredReq,
      attempt_id: crypto.randomUUID(),
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      operation: "chat",
      model: "other-model",
      idempotency_key: null,
      fingerprint: "",
      customer_atoms: "50",
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: "USD",
      supplier_atoms: "50",
      expires_at: expires,
    });
    expect(recovered).toMatchObject({ ok: true, held_atoms: "50", credit_atoms: "0" });
    expect(await f.ledger.releaseHold(recoveredReq)).toBe(true);
    expect((await f.ledger.auditConservation()).ok).toBe(true);
  }));

test("symptom: cross-model failover draws pure credit for an unfunded target model while same-model failover preserves prior funded reservation", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await f.ledger.configureWalletCredit({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      expected_version: "0",
      credit_limit_atoms: "500",
    });
    await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      external_ref: "grant-primary-model-only",
      amount_atoms: "50",
      kind: "GRANT",
      models: ["gpt-4o"],
      priority: 10,
    });
    const expires = new Date(Date.now() + 60_000).toISOString();

    const reqId = crypto.randomUUID();
    const att1 = crypto.randomUUID();
    const initial = await f.ledger.acquireHold({
      request_id: reqId,
      attempt_id: att1,
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      operation: "chat",
      model: "gpt-4o",
      idempotency_key: null,
      fingerprint: "",
      customer_atoms: "200",
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: "USD",
      supplier_atoms: "50",
      expires_at: expires,
    });
    expect(initial).toMatchObject({ ok: true, held_atoms: "200", credit_atoms: "150" });

    const att2 = crypto.randomUUID();
    const sameModelSwitch = await f.ledger.switchSupplierAttempt({
      request_id: reqId,
      failed_attempt_id: att1,
      failed_outcome: "FAILED",
      next_attempt_id: att2,
      next_account_id: f.accountB.id,
      next_channel_id: f.channelB.id,
      next_currency: "USD",
      next_supplier_atoms: "50",
      required_customer_atoms: "300",
    });
    expect(sameModelSwitch).toMatchObject({ ok: true, held_atoms: "300" });

    const att3 = crypto.randomUUID();
    const crossModelBlocked = await f.ledger.switchSupplierAttempt({
      request_id: reqId,
      failed_attempt_id: att2,
      failed_outcome: "FAILED",
      next_attempt_id: att3,
      next_account_id: f.accountC.id,
      next_channel_id: f.channelC.id,
      next_currency: "USD",
      next_supplier_atoms: "50",
      next_model: "unfunded-fallback-model",
      required_customer_atoms: "200",
    });
    expect(crossModelBlocked).toMatchObject({
      ok: false,
      code: "insufficient_balance",
    });

    expect(await f.ledger.releaseHold(reqId)).toBe(true);
    expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
      available_atoms: "50",
      reserved_atoms: "0",
      credit_reserved_atoms: "0",
      debt_atoms: "0",
    });
    expect((await f.ledger.auditConservation()).ok).toBe(true);
  }));

test("property: cash-only clamping and credit-buffered admission respect the wallet ceiling", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      external_ref: "small-cash-600",
      amount_atoms: "600",
      kind: "CASH",
    });
    const expires = new Date(Date.now() + 60_000).toISOString();
    const quote = (bound: number) => ({
      customerAtoms: String(bound),
      supplierAtoms: String(Math.ceil(bound / 2)),
    });

    const clampReq = crypto.randomUUID();
    const clampAtt = crypto.randomUUID();
    const clamped = await f.ledger.acquireHold({
      request_id: clampReq,
      attempt_id: clampAtt,
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      operation: "chat",
      model: "gpt-4o",
      idempotency_key: null,
      fingerprint: "",
      customer_atoms: "2000",
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: "USD",
      supplier_atoms: "1000",
      expires_at: expires,
      clamp_to_budget: createOutputBudgetClamper({
        operation: "chat",
        body: { max_tokens: 2000 },
        requestedOutputBound: 2000,
        minClampedOutputTokens: 512,
        originalSupplierAtoms: 1000n,
        quoteForBound: quote,
      })!,
    });
    expect(clamped).toMatchObject({
      ok: true,
      held_atoms: "600",
      credit_atoms: "0",
      effective_output_bound: 600,
    });
    const settled = await f.ledger.commitTerminal({
      request_id: clampReq,
      billing_account_id: f.billingAccount.id,
      selected_attempt_id: clampAtt,
      channel_id: f.channelA.id,
      billing_price_id: f.flatBillingPrice.id,
      cost_version_id: f.costPrice.id,
      usage: { input_tokens: "500", output_tokens: "0" },
      billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
      billing_basis: "PROVIDER_USAGE",
      supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
      supplier_currency: "USD",
    });
    expect(settled).toMatchObject({ ok: true, customer_atoms: "500", debt_atoms: "0" });

    const tooSmallClamp = await f.ledger.acquireHold({
      request_id: crypto.randomUUID(),
      attempt_id: crypto.randomUUID(),
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      operation: "chat",
      model: "gpt-4o",
      idempotency_key: null,
      fingerprint: "",
      customer_atoms: "2000",
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: "USD",
      supplier_atoms: "1000",
      expires_at: expires,
      clamp_to_budget: createOutputBudgetClamper({
        operation: "chat",
        body: { max_tokens: 2000 },
        requestedOutputBound: 2000,
        minClampedOutputTokens: 512,
        originalSupplierAtoms: 1000n,
        quoteForBound: quote,
      })!,
    });
    expect(tooSmallClamp).toMatchObject({ ok: false, code: "insufficient_balance" });
    expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
      available_atoms: "100",
      debt_atoms: "0",
    });

    await f.ledger.configureWalletCredit({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      expected_version: "0",
      credit_limit_atoms: "500",
    });
    const overCeilingUnclamped = await f.ledger.acquireHold({
      request_id: crypto.randomUUID(),
      attempt_id: crypto.randomUUID(),
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      operation: "chat",
      model: "gpt-4o",
      idempotency_key: null,
      fingerprint: "",
      customer_atoms: "601",
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: "USD",
      supplier_atoms: "100",
      expires_at: expires,
    });
    expect(overCeilingUnclamped).toMatchObject({ ok: false, code: "insufficient_balance" });

    const exactCeilingReq = crypto.randomUUID();
    const exactCeiling = await f.ledger.acquireHold({
      request_id: exactCeilingReq,
      attempt_id: crypto.randomUUID(),
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      operation: "chat",
      model: "gpt-4o",
      idempotency_key: null,
      fingerprint: "",
      customer_atoms: "600",
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: "USD",
      supplier_atoms: "100",
      expires_at: expires,
    });
    expect(exactCeiling).toMatchObject({ ok: true, held_atoms: "600", credit_atoms: "500" });

    const concurrentSecond = await f.ledger.acquireHold({
      request_id: crypto.randomUUID(),
      attempt_id: crypto.randomUUID(),
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      operation: "chat",
      model: "gpt-4o",
      idempotency_key: null,
      fingerprint: "",
      customer_atoms: "1",
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: "USD",
      supplier_atoms: "1",
      expires_at: expires,
    });
    expect(concurrentSecond).toMatchObject({ ok: false, code: "insufficient_balance" });

    expect(await f.ledger.releaseHold(exactCeilingReq)).toBe(true);
    expect((await f.ledger.auditConservation()).ok).toBe(true);
  }));

test("symptom: active lease fast path admits new holds after wallet enters unsettled debt", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const ledger = createLedgerEngine(db, {
      leaseIdleReleaseMs: 60_000,
      leaseTtlMs: 60_000,
      batchWindowMs: 2,
    });
    const expires = new Date(Date.now() + 60_000).toISOString();
    try {
      await f.ledger.rechargeSupplier({
        account_id: f.accountA.id,
        currency: "USD",
        external_ref: "lease-debt-gate-sup",
        amount_atoms: "500000000",
      });
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "lease-debt-gate-cash",
        amount_atoms: "100000000",
        kind: "CASH",
      });
      await f.ledger.configureWalletCredit({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        expected_version: "0",
        credit_limit_atoms: "1000",
      });

      const makeHoldInput = () => ({
        request_id: crypto.randomUUID(),
        attempt_id: crypto.randomUUID(),
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        operation: "chat" as const,
        model: "gpt-4o",
        idempotency_key: null,
        fingerprint: "",
        customer_atoms: "200",
        supplier_account_id: f.accountA.id,
        supplier_channel_id: f.channelA.id,
        supplier_currency: "USD",
        supplier_atoms: "100",
        expires_at: expires,
      });

      const warmInputs = Array.from({ length: 16 }, makeHoldInput);
      const warmRes = await Promise.all(warmInputs.map((i) => ledger.acquireHold(i)));
      expect(warmRes.every((r) => r.ok)).toBe(true);
      await Promise.all(warmInputs.map((i) => ledger.releaseHold(i.request_id)));

      const leasedProbe = makeHoldInput();
      expect(await ledger.acquireHold(leasedProbe)).toMatchObject({ ok: true });
      const [probeRow] = await db<{ wallet_lease_id: string | null }[]>`
        SELECT wallet_lease_id::text FROM public.billing_holds WHERE request_id = ${leasedProbe.request_id}::uuid
      `;
      expect(probeRow?.wallet_lease_id).toBeTruthy();
      expect(await ledger.releaseHold(leasedProbe.request_id)).toBe(true);

      const walletBefore = (await ledger.getWallet(f.billingAccount.id, "PTS"))!;
      await f.ledger.adjustWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "lease-debt-gate-create-debt",
        delta_atoms: (-(BigInt(walletBefore.available_atoms) + 10n)).toString(),
        force_debt: true,
        reason: "create small debt below credit limit while lease is active",
      });
      expect(await ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
        debt_atoms: "10",
        freeze_reason: null,
      });

      expect(await ledger.acquireHold(makeHoldInput())).toEqual({
        ok: false,
        code: "insufficient_balance",
        message: "Wallet has unsettled debt",
      });

      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "lease-debt-gate-repay",
        amount_atoms: "10",
        kind: "CASH",
      });
      const recovered = makeHoldInput();
      expect(await ledger.acquireHold(recovered)).toMatchObject({ ok: true });
      expect(await ledger.releaseHold(recovered.request_id)).toBe(true);
      expect((await ledger.auditConservation()).ok).toBe(true);
    } finally {
      await ledger.drain();
      await f.ledger.drain();
    }
  }));
