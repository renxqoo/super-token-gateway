import { expect, test } from "bun:test";
import { quoteReservation, type ReservationPrice } from "@gateway/kernel";
import { createLedgerEngine } from "@gateway/ledger";
import { createOutputBudgetClamper } from "../../apps/gateway/src/inference/output-clamping.ts";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

const minimaxCustPrice: ReservationPrice = {
  provider_id: "ch-a",
  id: "pv-cust",
  currency: "USD",
  basis: "PROVIDER_USAGE",
  rates: {
    input_tokens: { numerator: "640000000000000100", denominator: "1000000" },
    output_tokens: { numerator: "2480000000000000400", denominator: "1000000" },
  },
  ceilings: { output_tokens: "128000" },
};

const minimaxSupPrice: ReservationPrice = {
  provider_id: "ch-a",
  id: "pv-sup",
  currency: "CNY",
  basis: "PROVIDER_USAGE",
  rates: {
    input_tokens: { numerator: "5000000000000000000", denominator: "1000000" },
    output_tokens: { numerator: "20000000000000000000", denominator: "1000000" },
  },
  ceilings: { output_tokens: "128000" },
};

function quoteMinimax(bound: number) {
  return {
    customerAtoms: quoteReservation([minimaxCustPrice], "USD", {}, bound === 0 ? "zero" : bound)
      .amount_atoms,
    supplierAtoms: quoteReservation([minimaxSupPrice], "CNY", {}, bound === 0 ? "zero" : bound)
      .amount_atoms,
  };
}

test("low-balance restricted grant clamps output atomically, blocks concurrent second request, settles surplus, and preserves conservation", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await f.ledger.rechargeSupplier({
      account_id: f.accountA.id,
      currency: "CNY",
      external_ref: "sup-cny",
      amount_atoms: "100000000000000000000",
    });
    await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "USD",
      external_ref: "grant-m4",
      amount_atoms: "311223439999999931",
      kind: "GRANT",
      priority: 100,
      models: ["MiniMax-M4"],
      operations: ["chat", "responses", "messages", "gemini"],
    });
    await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "USD",
      external_ref: "grant-other",
      amount_atoms: "997357619449410082",
      kind: "GRANT",
      priority: 100,
      models: ["deepseek-flash"],
      operations: [],
    });

    const full = quoteMinimax(128_000);
    const makeClamp = () =>
      createOutputBudgetClamper({
        operation: "messages",
        body: { max_tokens: 128_000 },
        requestedOutputBound: 128_000,
        minClampedOutputTokens: 512,
        originalSupplierAtoms: BigInt(full.supplierAtoms),
        quoteForBound: quoteMinimax,
      });

    const req1 = crypto.randomUUID();
    const att1 = crypto.randomUUID();
    const req2 = crypto.randomUUID();
    const att2 = crypto.randomUUID();
    const expires = new Date(Date.now() + 60_000).toISOString();

    const [h1, h2] = await Promise.all([
      f.ledger.acquireHold({
        request_id: req1,
        attempt_id: att1,
        billing_account_id: f.billingAccount.id,
        currency: "USD",
        operation: "messages",
        model: "MiniMax-M4",
        idempotency_key: null,
        fingerprint: "",
        customer_atoms: full.customerAtoms,
        supplier_account_id: f.accountA.id,
        supplier_channel_id: f.channelA.id,
        supplier_currency: "CNY",
        supplier_atoms: full.supplierAtoms,
        expires_at: expires,
        clamp_to_budget: makeClamp()!,
      }),
      f.ledger.acquireHold({
        request_id: req2,
        attempt_id: att2,
        billing_account_id: f.billingAccount.id,
        currency: "USD",
        operation: "messages",
        model: "MiniMax-M4",
        idempotency_key: null,
        fingerprint: "",
        customer_atoms: full.customerAtoms,
        supplier_account_id: f.accountA.id,
        supplier_channel_id: f.channelA.id,
        supplier_currency: "CNY",
        supplier_atoms: full.supplierAtoms,
        expires_at: expires,
        clamp_to_budget: makeClamp()!,
      }),
    ]);

    const winner = h1.ok ? { res: h1, req: req1, att: att1 } : { res: h2, req: req2, att: att2 };
    const loser = h1.ok ? h2 : h1;
    expect(winner.res.ok).toBe(true);
    if (!winner.res.ok) throw new Error("Expected winner");
    expect(winner.res.effective_output_bound).toBe(125493);
    expect(winner.res.held_atoms).toBe(quoteMinimax(125493).customerAtoms);
    expect(winner.res.credit_atoms).toBe("0");

    expect(loser.ok).toBe(false);
    if (loser.ok) throw new Error("Expected loser");
    expect(loser.code).toBe("insufficient_balance");
    expect(loser.message).toContain("can afford at most 0 output tokens (minimum required: 512)");

    const settled = await f.ledger.commitTerminal({
      request_id: winner.req,
      billing_account_id: f.billingAccount.id,
      selected_attempt_id: winner.att,
      channel_id: f.channelA.id,
      billing_price_id: f.billingPrice.id,
      cost_version_id: f.costPrice.id,
      usage: { input_tokens: "357", output_tokens: "3221" },
      billing_pricing: { currency: "USD", rates: minimaxCustPrice.rates },
      billing_basis: "PROVIDER_USAGE",
      supplier_pricing: { currency: "CNY", rates: minimaxSupPrice.rates },
      supplier_basis: "PROVIDER_USAGE",
      supplier_currency: "CNY",
    });
    expect(settled.ok).toBe(true);

    const nextReq = crypto.randomUUID();
    const nextHold = await f.ledger.acquireHold({
      request_id: nextReq,
      attempt_id: crypto.randomUUID(),
      billing_account_id: f.billingAccount.id,
      currency: "USD",
      operation: "messages",
      model: "MiniMax-M4",
      idempotency_key: null,
      fingerprint: "",
      customer_atoms: full.customerAtoms,
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: "CNY",
      supplier_atoms: full.supplierAtoms,
      expires_at: expires,
      clamp_to_budget: makeClamp()!,
    });
    expect(nextHold.ok).toBe(true);
    if (!nextHold.ok) throw new Error("Expected follow-up hold");
    expect(nextHold.effective_output_bound).toBeLessThan(125493);
    expect(nextHold.effective_output_bound).toBeGreaterThan(120000);
    await f.ledger.releaseHold(nextReq);

    const conservation = await f.ledger.auditConservation();
    expect(conservation.ok).toBe(true);
  }));

test("credit limit coexists with clamping and negative settled balance rejects without clamping", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      external_ref: "cash-credit",
      amount_atoms: "1000",
      kind: "CASH",
      priority: 100,
    });
    const creditPolicy = await f.ledger.configureWalletCredit({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      expected_version: "0",
      credit_limit_atoms: "500",
    });
    expect(creditPolicy.credit_limit_atoms).toBe("500");

    const quote = (bound: number) => ({
      customerAtoms: String(bound),
      supplierAtoms: String(Math.ceil(bound / 2)),
    });
    const expires = new Date(Date.now() + 60_000).toISOString();

    const fullFitsCreditReq = crypto.randomUUID();
    const fullFitsCredit = await f.ledger.acquireHold({
      request_id: fullFitsCreditReq,
      attempt_id: crypto.randomUUID(),
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      operation: "chat",
      model: "gpt-4o",
      idempotency_key: null,
      fingerprint: "",
      customer_atoms: "1200",
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: "USD",
      supplier_atoms: "600",
      expires_at: expires,
      clamp_to_budget: createOutputBudgetClamper({
        operation: "chat",
        body: { max_tokens: 1200 },
        requestedOutputBound: 1200,
        minClampedOutputTokens: 512,
        originalSupplierAtoms: 600n,
        quoteForBound: quote,
      })!,
    });
    expect(fullFitsCredit.ok).toBe(true);
    if (!fullFitsCredit.ok) throw new Error("Expected credit-backed full hold");
    expect(fullFitsCredit.effective_output_bound).toBeUndefined();
    expect(fullFitsCredit.held_atoms).toBe("1200");
    expect(fullFitsCredit.credit_atoms).toBe("200");
    await f.ledger.releaseHold(fullFitsCreditReq);

    const clampWithCreditReq = crypto.randomUUID();
    const clampWithCreditAtt = crypto.randomUUID();
    const clampWithCredit = await f.ledger.acquireHold({
      request_id: clampWithCreditReq,
      attempt_id: clampWithCreditAtt,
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
    expect(clampWithCredit.ok).toBe(true);
    if (!clampWithCredit.ok) throw new Error("Expected credit-bounded clamp");
    expect(clampWithCredit.effective_output_bound).toBe(1500);
    expect(clampWithCredit.held_atoms).toBe("1500");
    expect(clampWithCredit.credit_atoms).toBe("500");

    const settled = await f.ledger.commitTerminal({
      request_id: clampWithCreditReq,
      billing_account_id: f.billingAccount.id,
      selected_attempt_id: clampWithCreditAtt,
      channel_id: f.channelA.id,
      billing_price_id: f.billingPrice.id,
      cost_version_id: f.costPrice.id,
      usage: { input_tokens: "0", output_tokens: "1200" },
      billing_pricing: {
        currency: "PTS",
        rates: { output_tokens: { numerator: "1", denominator: "1" } },
      },
      billing_basis: "PROVIDER_USAGE",
      supplier_pricing: {
        currency: "USD",
        rates: { output_tokens: { numerator: "1", denominator: "2" } },
      },
      supplier_basis: "PROVIDER_USAGE",
      supplier_currency: "USD",
    });
    expect(settled.ok).toBe(true);

    let clampCalledOnNegative = false;
    const blocked = await f.ledger.acquireHold({
      request_id: crypto.randomUUID(),
      attempt_id: crypto.randomUUID(),
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      operation: "chat",
      model: "gpt-4o",
      idempotency_key: null,
      fingerprint: "",
      customer_atoms: "100",
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: "USD",
      supplier_atoms: "50",
      expires_at: expires,
      clamp_to_budget: () => {
        clampCalledOnNegative = true;
        return null;
      },
    });
    expect(blocked).toEqual({
      ok: false,
      code: "insufficient_balance",
      message: "Wallet has a negative settled balance",
    });
    expect(clampCalledOnNegative).toBe(false);

    expect((await f.ledger.auditConservation()).ok).toBe(true);
  }));

test("failover switchSupplierAttempt clamps pricier backup without overdrawing and idle wallet lease is reclaimed before clamping", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await f.ledger.rechargeSupplier({
      account_id: f.accountA.id,
      currency: "USD",
      external_ref: "sup-a-extra",
      amount_atoms: "100000000",
    });
    await f.ledger.rechargeSupplier({
      account_id: f.accountB.id,
      currency: "USD",
      external_ref: "sup-b-extra",
      amount_atoms: "100000000",
    });
    await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      external_ref: "cash-1",
      amount_atoms: "500000",
      kind: "CASH",
      priority: 100,
    });

    const primaryQuote = (bound: number) => ({
      customerAtoms: String(bound * 5),
      supplierAtoms: String(bound * 2),
    });
    const backupQuote = (bound: number) => ({
      customerAtoms: String(bound * 10),
      supplierAtoms: String(bound * 4),
    });

    const reqId = crypto.randomUUID();
    const att1 = crypto.randomUUID();
    const expires = new Date(Date.now() + 60_000).toISOString();
    const fullPrimary = primaryQuote(100_000);
    const first = await f.ledger.acquireHold({
      request_id: reqId,
      attempt_id: att1,
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      operation: "chat",
      model: "gpt-4o",
      idempotency_key: null,
      fingerprint: "",
      customer_atoms: fullPrimary.customerAtoms,
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: "USD",
      supplier_atoms: fullPrimary.supplierAtoms,
      expires_at: expires,
    });
    expect(first.ok).toBe(true);

    const fullBackup = backupQuote(100_000);
    const sw = await f.ledger.switchSupplierAttempt({
      request_id: reqId,
      failed_attempt_id: att1,
      failed_outcome: "FAILED",
      next_attempt_id: crypto.randomUUID(),
      next_account_id: f.accountB.id,
      next_channel_id: f.channelB.id,
      next_currency: "USD",
      next_supplier_atoms: fullBackup.supplierAtoms,
      required_customer_atoms: fullBackup.customerAtoms,
      expires_at: expires,
      clamp_to_budget: createOutputBudgetClamper({
        operation: "chat",
        body: { max_tokens: 100_000 },
        requestedOutputBound: 100_000,
        minClampedOutputTokens: 512,
        originalSupplierAtoms: BigInt(fullBackup.supplierAtoms),
        quoteForBound: backupQuote,
      })!,
    });
    expect(sw.ok).toBe(true);
    if (!sw.ok) throw new Error("Expected clamped failover");
    expect(sw.effective_output_bound).toBe(50_000);
    expect(sw.held_atoms).toBe("500000");
    await f.ledger.releaseHold(reqId);

    const leasedLedger = createLedgerEngine(db, {
      enableLeases: true,
      leaseIdleReleaseMs: 60_000,
      walletLeaseIdleReleaseMs: 60_000,
    });
    try {
      const funded = await leasedLedger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "cash-lease-seed",
        amount_atoms: "1000000000",
        kind: "CASH",
        priority: 100,
      });
      const walletId = funded.wallet_id;
      const countActiveLeases = async () =>
        (
          await db<{ n: number }[]>`
            SELECT count(*)::int AS n FROM public.wallet_leases
            WHERE wallet_id = ${walletId}::uuid AND state = 'ACTIVE'
          `
        )[0]!.n;

      const warmUpLease = async () => {
        const ids = await Promise.all(
          Array.from({ length: 16 }, async () => {
            const rid = crypto.randomUUID();
            const h = await leasedLedger.acquireHold({
              request_id: rid,
              attempt_id: crypto.randomUUID(),
              billing_account_id: f.billingAccount.id,
              currency: "PTS",
              operation: "chat",
              model: "gpt-4o",
              idempotency_key: null,
              fingerprint: "",
              customer_atoms: "1000",
              supplier_account_id: f.accountA.id,
              supplier_channel_id: f.channelA.id,
              supplier_currency: "USD",
              supplier_atoms: "500",
              expires_at: expires,
            });
            expect(h.ok).toBe(true);
            return rid;
          }),
        );
        for (const rid of ids) await leasedLedger.releaseHold(rid);
        expect(await countActiveLeases()).toBeGreaterThanOrEqual(1);
      };

      await warmUpLease();

      const channelBReq = crypto.randomUUID();
      const channelBHold = await leasedLedger.acquireHold({
        request_id: channelBReq,
        attempt_id: crypto.randomUUID(),
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        operation: "chat",
        model: "gpt-4o",
        idempotency_key: null,
        fingerprint: "",
        customer_atoms: "5000",
        supplier_account_id: f.accountB.id,
        supplier_channel_id: f.channelB.id,
        supplier_currency: "USD",
        supplier_atoms: "1000",
        expires_at: expires,
        clamp_to_budget: createOutputBudgetClamper({
          operation: "chat",
          body: { max_tokens: 5000 },
          requestedOutputBound: 5000,
          minClampedOutputTokens: 512,
          originalSupplierAtoms: 1000n,
          quoteForBound: (bound) => ({
            customerAtoms: String(bound),
            supplierAtoms: String(Math.ceil(bound / 5)),
          }),
        })!,
      });
      expect(channelBHold.ok).toBe(true);
      if (channelBHold.ok) expect(channelBHold.effective_output_bound).toBeUndefined();
      expect(await countActiveLeases()).toBeGreaterThanOrEqual(1);
      await leasedLedger.releaseHold(channelBReq);

      const spendKey = await f.catalog.upsertApiKey({
        billing_account_id: f.billingAccount.id,
        name: "spend-limited-key",
        verifier: `v-${crypto.randomUUID()}`,
        prefix: "sk_lim",
        spend_limit_atoms: "900000000",
      });
      const spendReq = crypto.randomUUID();
      const bigQuote = (bound: number) => ({
        customerAtoms: String(BigInt(bound) * 100_000n),
        supplierAtoms: String(bound),
      });
      const huge = bigQuote(20_000);
      const makeHugeClamp = () =>
        createOutputBudgetClamper({
          operation: "chat",
          body: { max_tokens: 20_000 },
          requestedOutputBound: 20_000,
          minClampedOutputTokens: 512,
          originalSupplierAtoms: BigInt(huge.supplierAtoms),
          quoteForBound: bigQuote,
        })!;
      const spendHold = await leasedLedger.acquireHold({
        request_id: spendReq,
        attempt_id: crypto.randomUUID(),
        billing_account_id: f.billingAccount.id,
        api_key_id: spendKey.id,
        currency: "PTS",
        operation: "chat",
        model: "gpt-4o",
        idempotency_key: null,
        fingerprint: "",
        customer_atoms: huge.customerAtoms,
        supplier_account_id: f.accountA.id,
        supplier_channel_id: f.channelA.id,
        supplier_currency: "USD",
        supplier_atoms: huge.supplierAtoms,
        expires_at: expires,
        clamp_to_budget: makeHugeClamp(),
      });
      expect(spendHold.ok).toBe(true);
      if (!spendHold.ok) throw new Error("Expected spend-key reclaimed hold");
      expect(spendHold.effective_output_bound).toBe(9000);
      expect(await countActiveLeases()).toBe(0);
      await leasedLedger.releaseHold(spendReq);

      await warmUpLease();

      const makeBigHold = (rid: string) =>
        leasedLedger.acquireHold({
          request_id: rid,
          attempt_id: crypto.randomUUID(),
          billing_account_id: f.billingAccount.id,
          currency: "PTS",
          operation: "chat",
          model: "gpt-4o",
          idempotency_key: null,
          fingerprint: "",
          customer_atoms: huge.customerAtoms,
          supplier_account_id: f.accountA.id,
          supplier_channel_id: f.channelA.id,
          supplier_currency: "USD",
          supplier_atoms: huge.supplierAtoms,
          expires_at: expires,
          clamp_to_budget: makeHugeClamp(),
        });
      const bigReq1 = crypto.randomUUID();
      const bigReq2 = crypto.randomUUID();
      const [big1, big2] = await Promise.all([makeBigHold(bigReq1), makeBigHold(bigReq2)]);
      expect(await countActiveLeases()).toBe(0);
      const bigWinner = big1.ok ? { res: big1, req: bigReq1 } : { res: big2, req: bigReq2 };
      const bigLoser = big1.ok ? big2 : big1;
      expect(bigWinner.res.ok).toBe(true);
      if (!bigWinner.res.ok) throw new Error("Expected concurrent lease-reclaimed winner");
      expect(bigWinner.res.effective_output_bound).toBe(10_005);
      expect(bigLoser.ok).toBe(false);
      await leasedLedger.releaseHold(bigWinner.req);

      await warmUpLease();

      const swReq = crypto.randomUUID();
      const swAtt1 = crypto.randomUUID();
      const swInitial = await leasedLedger.acquireHold({
        request_id: swReq,
        attempt_id: swAtt1,
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        operation: "chat",
        model: "gpt-4o",
        idempotency_key: null,
        fingerprint: "",
        customer_atoms: "1000",
        supplier_account_id: f.accountA.id,
        supplier_channel_id: f.channelA.id,
        supplier_currency: "USD",
        supplier_atoms: "500",
        expires_at: expires,
      });
      expect(swInitial.ok).toBe(true);
      const swModel = await leasedLedger.switchSupplierAttempt({
        request_id: swReq,
        failed_attempt_id: swAtt1,
        failed_outcome: "FAILED",
        next_attempt_id: crypto.randomUUID(),
        next_model: "gpt-4.1",
        next_account_id: f.accountB.id,
        next_channel_id: f.channelB.id,
        next_currency: "USD",
        next_supplier_atoms: huge.supplierAtoms,
        required_customer_atoms: huge.customerAtoms,
        expires_at: expires,
        clamp_to_budget: makeHugeClamp(),
      });
      expect(swModel.ok).toBe(true);
      if (!swModel.ok) throw new Error("Expected switchSupplierAttempt lease-reclaimed clamp");
      expect(swModel.effective_output_bound).toBe(10_005);
      expect(await countActiveLeases()).toBe(0);
      await leasedLedger.releaseHold(swReq);
    } finally {
      await leasedLedger.drain();
    }

    const conservation = await f.ledger.auditConservation();
    expect(conservation.ok).toBe(true);
  }));

test("frozen wallet rejects without clamping and enterprise member allocation clamps strictly to allocated funds", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      external_ref: "cash-freeze-test",
      amount_atoms: "5000",
      kind: "CASH",
      priority: 100,
    });
    await f.ledger.setWalletFreeze({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      frozen: true,
      reason: "manual_hold",
      actor: "ops",
    });
    let clampInvoked = false;
    const frozenRes = await f.ledger.acquireHold({
      request_id: crypto.randomUUID(),
      attempt_id: crypto.randomUUID(),
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      operation: "chat",
      model: "gpt-4o",
      idempotency_key: null,
      fingerprint: "",
      customer_atoms: "10000",
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: "USD",
      supplier_atoms: "5000",
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      clamp_to_budget: () => {
        clampInvoked = true;
        return null;
      },
    });
    expect(frozenRes.ok).toBe(false);
    if (!frozenRes.ok) expect(frozenRes.code).toBe("wallet_frozen");
    expect(clampInvoked).toBe(false);

    const entAccount = await f.catalog.upsertBillingAccount({
      name: "ent-clamp-account",
      external_ref: "console:org:ent-clamp",
      currency: "PTS",
      rpm: 1000,
      tpm: 1000000,
      concurrency: 100,
    });
    await f.ledger.creditWallet({
      billing_account_id: entAccount.id,
      currency: "PTS",
      external_ref: "ent-pool",
      amount_atoms: "50000",
      kind: "CASH",
      priority: 100,
    });
    await f.ledger.enableEnterpriseAllocations(entAccount.id);
    const memberId = crypto.randomUUID();
    const userId = crypto.randomUUID();
    await f.ledger.applyEnterpriseMember({
      billing_account_id: entAccount.id,
      member_id: memberId,
      user_id: userId,
      active: true,
    });
    await f.ledger.allocateEnterpriseFunds({
      billing_account_id: entAccount.id,
      operation_id: crypto.randomUUID(),
      member_id: memberId,
      actor_id: userId,
      amount_atoms: "1200",
      expires_at: null,
      reason: "member_budget",
    });
    const memberKey = await f.catalog.upsertApiKey({
      billing_account_id: entAccount.id,
      enterprise_member_id: memberId,
      name: "ent-member-key",
      verifier: `v-${crypto.randomUUID()}`,
      prefix: "sk_ent",
    });
    const quote = (bound: number) => ({
      customerAtoms: String(bound),
      supplierAtoms: String(Math.ceil(bound / 2)),
    });
    const entReq = crypto.randomUUID();
    const entHold = await f.ledger.acquireHold({
      request_id: entReq,
      attempt_id: crypto.randomUUID(),
      billing_account_id: entAccount.id,
      api_key_id: memberKey.id,
      currency: "PTS",
      operation: "chat",
      model: "gpt-4o",
      idempotency_key: null,
      fingerprint: "",
      customer_atoms: "5000",
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: "USD",
      supplier_atoms: "2500",
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      clamp_to_budget: createOutputBudgetClamper({
        operation: "chat",
        body: { max_tokens: 5000 },
        requestedOutputBound: 5000,
        minClampedOutputTokens: 512,
        originalSupplierAtoms: 2500n,
        quoteForBound: quote,
      })!,
    });
    expect(entHold.ok).toBe(true);
    if (!entHold.ok) throw new Error("Expected clamped enterprise hold");
    expect(entHold.effective_output_bound).toBe(1200);
    expect(entHold.held_atoms).toBe("1200");
    await f.ledger.releaseHold(entReq);

    expect((await f.ledger.auditConservation()).ok).toBe(true);
  }));
