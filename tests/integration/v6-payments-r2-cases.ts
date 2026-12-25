import { expect, test } from "bun:test";
import { type QuotaGuard, creditTopup, expireDueGrants } from "@gateway/billing";
import { fastUuidV7 } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import {
  type PaymentsService,
  createStripeAdapter,
  getInvoice,
  initiateOrderRefund,
  listInvoices,
  triggerReferralReward,
} from "@gateway/payments";
import type { SQL } from "bun";

export type StripeRefundMockMode = "succeeded" | "pending" | "fail" | "slow_succeeded";

export type PaymentsR2Context = {
  readonly db: SQL;
  readonly redis: QuotaGuard;
  readonly buildService: () => PaymentsService;
  readonly seedOrg: (
    currency: SettlementCurrency,
    referredByOrgId?: string,
  ) => Promise<{ orgId: string; keyId: string }>;
  readonly settleOne: (orgId: string, apiKeyId: string, costAtoms: bigint) => Promise<unknown>;
  readonly stripeEvent: (
    id: string,
    type: string,
    object: Record<string, unknown>,
  ) => { raw: Uint8Array; headers: Headers };
  readonly assertConserved: () => Promise<void>;
  readonly getStripeRefundCalls: () => number;
  readonly setStripeRefundMode: (mode: StripeRefundMockMode) => void;
  readonly setStripeChargeRefunds: (chargeId: string, refunds: Record<string, unknown>[]) => void;
};

export function registerPaymentsR2Tests(getCtx: () => PaymentsR2Context): void {
  test("C1: Stripe canonical unexpanded charge.refunded list, post-admin-refund webhook no-op, empty-metadata dispute, and currency mismatch", async () => {
    const {
      db,
      redis,
      buildService,
      seedOrg,
      stripeEvent,
      assertConserved,
      setStripeChargeRefunds,
    } = getCtx();
    const svc = buildService();
    const { orgId } = await seedOrg("USD");
    const ord = await svc.createTopupOrder("stripe", {
      organizationId: orgId,
      fiatCurrency: "USD",
      fiatAmountCents: 1000,
    });
    const pi = `pi_r2_c1_${ord.order.id.slice(0, 8)}`;
    const ch = `ch_${pi}`;
    const paidEv = stripeEvent(`evt_c1_paid_${pi}`, "checkout.session.completed", {
      id: ord.order.external_id,
      payment_intent: pi,
      payment_status: "paid",
      amount_total: 1000,
      currency: "usd",
      metadata: { order_id: ord.order.id },
    });
    expect((await svc.handleWebhook("stripe", paidEv.raw, paidEv.headers)).applied).toBe(true);
    const [stored] = await db<{ external_id: string }[]>`
      SELECT external_id FROM public.payment_orders WHERE id = ${ord.order.id}::uuid
    `;
    expect(stored!.external_id).toBe(pi);

    setStripeChargeRefunds(ch, [
      { id: `re_c1_1_${pi}`, status: "succeeded", amount: 300, currency: "usd", created: 100 },
    ]);
    const ref1 = stripeEvent(`evt_c1_ref1_${pi}`, "charge.refunded", {
      id: ch,
      payment_intent: pi,
      currency: "usd",
      amount_refunded: 300,
    });
    expect((await svc.handleWebhook("stripe", ref1.raw, ref1.headers)).applied).toBe(true);
    expect((await redis.inspectOrgState(orgId))?.availAtoms).toBe(7_000_000_000n);

    setStripeChargeRefunds(ch, [
      { id: `re_c1_2_${pi}`, status: "succeeded", amount: 200, currency: "usd", created: 200 },
      { id: `re_c1_1_${pi}`, status: "succeeded", amount: 300, currency: "usd", created: 100 },
    ]);
    const ref2 = stripeEvent(`evt_c1_ref2_${pi}`, "charge.refunded", {
      id: ch,
      payment_intent: pi,
      currency: "usd",
      amount_refunded: 500,
    });
    expect((await svc.handleWebhook("stripe", ref2.raw, ref2.headers)).applied).toBe(true);
    expect((await redis.inspectOrgState(orgId))?.availAtoms).toBe(5_000_000_000n);

    const adminRef = await initiateOrderRefund(db, redis, {
      paymentOrderId: ord.order.id,
      fiatCents: 200,
      kind: "REFUND",
      reason: "admin partial",
      idempotencyKey: `idem-c1-admin-${pi}`,
      adapter: svc.getAdapter("stripe"),
    });
    expect(adminRef.applied).toBe(true);
    expect(adminRef.refundStatus).toBe("SUCCEEDED");
    expect((await redis.inspectOrgState(orgId))?.availAtoms).toBe(3_000_000_000n);

    setStripeChargeRefunds(ch, [
      {
        id: adminRef.externalRefundId,
        status: "succeeded",
        amount: 200,
        currency: "usd",
        created: 300,
      },
      { id: `re_c1_2_${pi}`, status: "succeeded", amount: 200, currency: "usd", created: 200 },
      { id: `re_c1_1_${pi}`, status: "succeeded", amount: 300, currency: "usd", created: 100 },
    ]);
    const ref3 = stripeEvent(`evt_c1_ref3_${pi}`, "charge.refunded", {
      id: ch,
      payment_intent: pi,
      currency: "usd",
      amount_refunded: 700,
    });
    expect((await svc.handleWebhook("stripe", ref3.raw, ref3.headers)).applied).toBe(false);
    expect((await redis.inspectOrgState(orgId))?.availAtoms).toBe(3_000_000_000n);

    const badCurr = stripeEvent(`evt_c1_badcur_${pi}`, "charge.refunded", {
      id: ch,
      payment_intent: pi,
      currency: "cny",
      amount_refunded: 800,
    });
    await expect(svc.handleWebhook("stripe", badCurr.raw, badCurr.headers)).rejects.toMatchObject({
      code: "CURRENCY_MISMATCH",
    });

    const dispEmptyMeta = stripeEvent(`evt_c1_disp_${pi}`, "charge.dispute.created", {
      id: `dp_${pi}`,
      payment_intent: pi,
      amount: 300,
      currency: "usd",
      metadata: {},
    });
    const cbRes = await svc.handleWebhook("stripe", dispEmptyMeta.raw, dispEmptyMeta.headers);
    expect(cbRes.applied).toBe(true);
    expect(cbRes.orderStatus).toBe("CHARGEBACK");
    expect((await redis.inspectOrgState(orgId))?.availAtoms).toBe(0n);
    await assertConserved();
  });

  test("C2: SUBSCRIPTION refund & chargeback cancel subscription, expire remaining allowance, recover consumed usage, and preserve I1-I6", async () => {
    const { db, redis, buildService, seedOrg, settleOne, stripeEvent, assertConserved } = getCtx();
    const svc = buildService();
    const planId = fastUuidV7();
    await db`INSERT INTO public.plans (id, code, name, currency, billing_cycle, price_fiat_cents, price_fiat_currency, allowance_atoms, reset_interval) VALUES (${planId}::uuid, 'sub-c2-plan', 'Sub C2 Plan', 'USD', 'MONTHLY', 2000, 'USD', 5000000000, 'MONTHLY')`;

    const vol = await seedOrg("USD");
    const volOrd = await svc.createSubscriptionOrder("stripe", {
      organizationId: vol.orgId,
      planId,
    });
    const volPaid = await svc.handleWebhook(
      "stripe",
      ...(() => {
        const ev = stripeEvent(`evt_c2_v_${volOrd.order.id}`, "checkout.session.completed", {
          id: volOrd.order.external_id,
          payment_intent: `pi_c2_v_${volOrd.order.id.slice(0, 8)}`,
          subscription: `sub_c2_v_${volOrd.order.id.slice(0, 8)}`,
          payment_status: "paid",
          amount_total: 2000,
          currency: "usd",
          metadata: { order_id: volOrd.order.id },
        });
        return [ev.raw, ev.headers] as const;
      })(),
    );
    await settleOne(vol.orgId, vol.keyId, 1_500_000_000n);

    await expect(
      initiateOrderRefund(db, redis, {
        paymentOrderId: volOrd.order.id,
        fiatCents: 2000,
        kind: "REFUND",
        reason: "no cash to cover consumed sub",
        idempotencyKey: `idem-c2-nocash-${volOrd.order.id}`,
        adapter: svc.getAdapter("stripe"),
      }),
    ).rejects.toMatchObject({ code: "INSUFFICIENT_CASH_FOR_REFUND" });

    await creditTopup(db, redis, {
      organizationId: vol.orgId,
      cashAtoms: 2_000_000_000n,
      idempotencyKey: `c2-cash-cover-${vol.orgId}`,
    });
    const volRef = await initiateOrderRefund(db, redis, {
      paymentOrderId: volOrd.order.id,
      fiatCents: 2000,
      kind: "REFUND",
      reason: "voluntary sub refund",
      idempotencyKey: `idem-c2-vol-${volOrd.order.id}`,
      adapter: svc.getAdapter("stripe"),
    });
    expect(volRef.applied).toBe(true);
    expect(volRef.orderStatus).toBe("REFUNDED");
    expect(volRef.creditAtoms).toBe(1_500_000_000n);
    expect(volRef.invoiceVoided).toBe(true);
    expect((await getInvoice(db, { invoiceId: volPaid.invoiceId! })).status).toBe("VOID");
    const [volSub] = await db<{ status: string; remaining_atoms: string }[]>`
      SELECT status, remaining_atoms::text FROM public.subscriptions WHERE organization_id = ${vol.orgId}::uuid
    `;
    expect(volSub).toEqual({ status: "CANCELLED", remaining_atoms: "0" });
    expect((await redis.inspectOrgState(vol.orgId))?.availAtoms).toBe(500_000_000n);

    const cb = await seedOrg("USD");
    const cbOrd = await svc.createSubscriptionOrder("stripe", { organizationId: cb.orgId, planId });
    const cbPi = `pi_c2_cb_${cbOrd.order.id.slice(0, 8)}`;
    const cbEv = stripeEvent(`evt_c2_cb_${cbOrd.order.id}`, "checkout.session.completed", {
      id: cbOrd.order.external_id,
      payment_intent: cbPi,
      subscription: `sub_c2_cb_${cbOrd.order.id.slice(0, 8)}`,
      payment_status: "paid",
      amount_total: 2000,
      currency: "usd",
      metadata: { order_id: cbOrd.order.id },
    });
    const cbPaid = await svc.handleWebhook("stripe", cbEv.raw, cbEv.headers);
    await settleOne(cb.orgId, cb.keyId, 2_000_000_000n);

    const dispEv = stripeEvent(`evt_c2_disp_${cbOrd.order.id}`, "charge.dispute.created", {
      id: `dp_c2_${cbOrd.order.id.slice(0, 8)}`,
      payment_intent: cbPi,
      amount: 2000,
      currency: "usd",
      metadata: {},
    });
    const cbRes = await svc.handleWebhook("stripe", dispEv.raw, dispEv.headers);
    expect(cbRes.applied).toBe(true);
    expect(cbRes.orderStatus).toBe("CHARGEBACK");
    expect((await redis.inspectOrgState(cb.orgId))?.frozenDebt).toBe(true);
    expect((await getInvoice(db, { invoiceId: cbPaid.invoiceId! })).status).toBe("VOID");
    const [cbSub] = await db<{ status: string; remaining_atoms: string }[]>`
      SELECT status, remaining_atoms::text FROM public.subscriptions WHERE organization_id = ${cb.orgId}::uuid
    `;
    expect(cbSub).toEqual({ status: "CANCELLED", remaining_atoms: "0" });
    await assertConserved();
  });

  test("C3: 2-phase refund serializes concurrent admins, handles PENDING+async webhook, and compensates PSP failure with I1-I6=0", async () => {
    const {
      db,
      redis,
      buildService,
      seedOrg,
      stripeEvent,
      assertConserved,
      getStripeRefundCalls,
      setStripeRefundMode,
    } = getCtx();
    const svc = buildService();
    const { orgId } = await seedOrg("USD");
    const ord = await svc.createTopupOrder("stripe", {
      organizationId: orgId,
      fiatCurrency: "USD",
      fiatAmountCents: 1000,
      bonusAtoms: 1_000_000_000n,
    });
    const pi = `pi_c3_${ord.order.id.slice(0, 8)}`;
    const paidEv = stripeEvent(`evt_c3_paid_${pi}`, "checkout.session.completed", {
      id: ord.order.external_id,
      payment_intent: pi,
      payment_status: "paid",
      amount_total: 1000,
      currency: "usd",
      metadata: { order_id: ord.order.id },
    });
    const paid = await svc.handleWebhook("stripe", paidEv.raw, paidEv.headers);

    try {
      setStripeRefundMode("fail");
      await expect(
        initiateOrderRefund(db, redis, {
          paymentOrderId: ord.order.id,
          fiatCents: 500,
          kind: "REFUND",
          reason: "psp error test",
          idempotencyKey: `idem-c3-fail-${pi}`,
          adapter: svc.getAdapter("stripe"),
        }),
      ).rejects.toMatchObject({ code: "STRIPE_API_ERROR" });
      expect((await redis.inspectOrgState(orgId))?.availAtoms).toBe(11_000_000_000n);
      const [afterFail] = await db<{ status: string; refunded_fiat_cents: number }[]>`
        SELECT status, refunded_fiat_cents FROM public.payment_orders WHERE id = ${ord.order.id}::uuid
      `;
      expect(afterFail).toEqual({ status: "PAID", refunded_fiat_cents: 0 });
      await assertConserved();

      setStripeRefundMode("slow_succeeded");
      const callsBefore = getStripeRefundCalls();
      const [rA, rB] = await Promise.allSettled([
        initiateOrderRefund(db, redis, {
          paymentOrderId: ord.order.id,
          fiatCents: 400,
          kind: "REFUND",
          reason: "concurrent A",
          idempotencyKey: `idem-c3-conc-a-${pi}`,
          adapter: svc.getAdapter("stripe"),
        }),
        initiateOrderRefund(db, redis, {
          paymentOrderId: ord.order.id,
          fiatCents: 400,
          kind: "REFUND",
          reason: "concurrent B",
          idempotencyKey: `idem-c3-conc-b-${pi}`,
          adapter: svc.getAdapter("stripe"),
        }),
      ]);
      const statuses = [rA.status, rB.status].sort();
      expect(statuses).toEqual(["fulfilled", "rejected"]);
      const rejected = rA.status === "rejected" ? rA.reason : (rB as PromiseRejectedResult).reason;
      expect(rejected).toMatchObject({ code: "REFUND_IN_PROGRESS" });
      expect(getStripeRefundCalls() - callsBefore).toBe(1);

      const fulfilledKey =
        rA.status === "fulfilled" ? `idem-c3-conc-a-${pi}` : `idem-c3-conc-b-${pi}`;
      const callsBeforeRetry = getStripeRefundCalls();
      const idempotentRetry = await initiateOrderRefund(db, redis, {
        paymentOrderId: ord.order.id,
        fiatCents: 400,
        kind: "REFUND",
        reason: "retry same key",
        idempotencyKey: fulfilledKey,
        adapter: svc.getAdapter("stripe"),
      });
      expect(idempotentRetry.applied).toBe(false);
      expect(idempotentRetry.refundStatus).toBe("SUCCEEDED");
      expect(getStripeRefundCalls()).toBe(callsBeforeRetry);

      setStripeRefundMode("pending");
      const pendRef = await initiateOrderRefund(db, redis, {
        paymentOrderId: ord.order.id,
        fiatCents: 600,
        kind: "REFUND",
        reason: "async pending",
        idempotencyKey: `idem-c3-pend-${pi}`,
        adapter: svc.getAdapter("stripe"),
      });
      expect(pendRef.applied).toBe(true);
      expect(pendRef.refundStatus).toBe("PENDING");
      expect(pendRef.invoiceVoided).toBe(false);
      const pendRetry = await initiateOrderRefund(db, redis, {
        paymentOrderId: ord.order.id,
        fiatCents: 600,
        kind: "REFUND",
        reason: "async pending retry",
        idempotencyKey: `idem-c3-pend-${pi}`,
        adapter: svc.getAdapter("stripe"),
      });
      expect(pendRetry.applied).toBe(false);
      expect(pendRetry.refundStatus).toBe("PENDING");
      expect((await redis.inspectOrgState(orgId))?.availAtoms).toBe(0n);
      expect((await getInvoice(db, { invoiceId: paid.invoiceId! })).status).toBe("ISSUED");

      const asyncWh = stripeEvent(`evt_c3_wh_${pi}`, "refund.updated", {
        id: pendRef.externalRefundId,
        status: "succeeded",
        amount: 600,
        currency: "usd",
        payment_intent: pi,
      });
      const whRes = await svc.handleWebhook("stripe", asyncWh.raw, asyncWh.headers);
      expect(whRes.applied).toBe(true);
      expect((await redis.inspectOrgState(orgId))?.availAtoms).toBe(0n);
      expect((await getInvoice(db, { invoiceId: paid.invoiceId! })).status).toBe("VOID");
      await assertConserved();
    } finally {
      setStripeRefundMode("succeeded");
    }
  });

  test("C4, M1, M2 & M5: same-owner self-referral blocked, cursor validation returns 400, renewal cannot resurrect CANCELLED sub, FIRST_TOPUP/TOPUP deduped", async () => {
    const { db, redis, buildService, seedOrg, stripeEvent, assertConserved } = getCtx();
    const svc = buildService();
    const orgA = await seedOrg("USD");
    const orgB = await seedOrg("USD", orgA.orgId);
    const sharedOwnerId = fastUuidV7();
    await db`INSERT INTO public.users (id, email, name) VALUES (${sharedOwnerId}::uuid, ${`c4-${sharedOwnerId}@example.com`}, 'Shared Owner')`;
    await db`INSERT INTO public.org_members (organization_id, user_id, role) VALUES (${orgA.orgId}::uuid, ${sharedOwnerId}::uuid, 'OWNER'), (${orgB.orgId}::uuid, ${sharedOwnerId}::uuid, 'OWNER')`;

    await expect(
      triggerReferralReward(db, redis, {
        refereeOrgId: orgB.orgId,
        triggerType: "TOPUP",
        triggerId: `c4-self-${orgB.orgId}`,
        baseAtoms: 1_000_000_000n,
      }),
    ).rejects.toMatchObject({ code: "SELF_REFERRAL_FORBIDDEN" });

    const memOrgA = await seedOrg("USD");
    const memOrgB = await seedOrg("USD", memOrgA.orgId);
    const sharedMemberId = fastUuidV7();
    await db`INSERT INTO public.users (id, email, name) VALUES (${sharedMemberId}::uuid, ${`r2b-mem-${sharedMemberId}@example.com`}, 'Shared Member')`;
    await db`INSERT INTO public.org_members (organization_id, user_id, role) VALUES (${memOrgA.orgId}::uuid, ${sharedMemberId}::uuid, 'MEMBER'), (${memOrgB.orgId}::uuid, ${sharedMemberId}::uuid, 'MEMBER')`;
    await expect(
      triggerReferralReward(db, redis, {
        refereeOrgId: memOrgB.orgId,
        triggerType: "TOPUP",
        triggerId: `r2b-shared-member-${memOrgB.orgId}`,
        baseAtoms: 1_000_000_000n,
      }),
    ).rejects.toMatchObject({ code: "SELF_REFERRAL_FORBIDDEN" });

    const selfOrd = await svc.createTopupOrder("stripe", {
      organizationId: orgB.orgId,
      fiatCurrency: "USD",
      fiatAmountCents: 1000,
    });
    const selfPaidEv = stripeEvent(
      `evt_c4_self_${selfOrd.order.id}`,
      "checkout.session.completed",
      {
        id: selfOrd.order.external_id,
        payment_status: "paid",
        amount_total: 1000,
        currency: "usd",
        metadata: { order_id: selfOrd.order.id },
      },
    );
    const selfPaid = await svc.handleWebhook("stripe", selfPaidEv.raw, selfPaidEv.headers);
    expect(selfPaid.applied).toBe(true);
    expect(selfPaid.referralRewardId).toBeNull();

    const legitRef = await seedOrg("USD");
    const legitEe = await seedOrg("USD", legitRef.orgId);
    const m5First = await triggerReferralReward(db, redis, {
      refereeOrgId: legitEe.orgId,
      triggerType: "FIRST_TOPUP",
      triggerId: `m5-dedup-${legitEe.orgId}`,
      baseAtoms: 1_000_000_000n,
    });
    expect(m5First.applied).toBe(true);
    const m5Dup = await triggerReferralReward(db, redis, {
      refereeOrgId: legitEe.orgId,
      triggerType: "TOPUP",
      triggerId: `m5-dedup-${legitEe.orgId}`,
      baseAtoms: 1_000_000_000n,
    });
    expect(m5Dup.applied).toBe(false);
    expect(m5Dup.rewardId).toBe(m5First.rewardId);

    await expect(
      listInvoices(db, { beforeIssuedAt: "not-a-date", beforeId: fastUuidV7() }),
    ).rejects.toMatchObject({ code: "INVALID_CURSOR", statusCode: 400 });
    await expect(
      listInvoices(db, { beforeIssuedAt: "2026-12-21T00:00:00.000Z", beforeId: "not-a-uuid" }),
    ).rejects.toMatchObject({ code: "INVALID_CURSOR", statusCode: 400 });

    const planId = fastUuidV7();
    await db`INSERT INTO public.plans (id, code, name, currency, billing_cycle, price_fiat_cents, price_fiat_currency, allowance_atoms, reset_interval) VALUES (${planId}::uuid, 'm2-cancel-plan', 'M2 Plan', 'USD', 'MONTHLY', 1000, 'USD', 3000000000, 'MONTHLY')`;
    const subOrg = await seedOrg("USD");
    const subOrd = await svc.createSubscriptionOrder("stripe", {
      organizationId: subOrg.orgId,
      planId,
    });
    const extSub = `sub_m2_${subOrd.order.id.slice(0, 8)}`;
    const subPaidEv = stripeEvent(`evt_m2_paid_${extSub}`, "checkout.session.completed", {
      id: subOrd.order.external_id,
      subscription: extSub,
      payment_status: "paid",
      amount_total: 1000,
      currency: "usd",
      metadata: { order_id: subOrd.order.id },
    });
    await svc.handleWebhook("stripe", subPaidEv.raw, subPaidEv.headers);
    const cancelEv = stripeEvent(`evt_m2_del_${extSub}`, "customer.subscription.deleted", {
      id: extSub,
    });
    expect((await svc.handleWebhook("stripe", cancelEv.raw, cancelEv.headers)).applied).toBe(true);
    const nowSec = Math.floor(Date.now() / 1000);
    const zombieRenew = stripeEvent(`evt_m2_zombie_${extSub}`, "invoice.paid", {
      id: `in_zombie_${extSub}`,
      billing_reason: "subscription_cycle",
      subscription: extSub,
      lines: { data: [{ period: { start: nowSec, end: nowSec + 2_592_000 } }] },
    });
    expect((await svc.handleWebhook("stripe", zombieRenew.raw, zombieRenew.headers)).applied).toBe(
      false,
    );
    expect((await redis.inspectOrgState(subOrg.orgId))?.availAtoms).toBe(0n);
    await assertConserved();
  });

  test("R2b-1: out-of-order unexpanded charge.refunded before refund.created deducts once and multi-partial charge.refunded deduplicates canonical re_ IDs", async () => {
    const {
      db,
      redis,
      buildService,
      seedOrg,
      stripeEvent,
      assertConserved,
      setStripeChargeRefunds,
    } = getCtx();
    const svc = buildService();
    const { orgId } = await seedOrg("USD");
    const ord = await svc.createTopupOrder("stripe", {
      organizationId: orgId,
      fiatCurrency: "USD",
      fiatAmountCents: 1000,
    });
    const pi = `pi_r2b1_${ord.order.id.slice(0, 8)}`;
    const ch = `ch_${pi}`;
    const paidEv = stripeEvent(`evt_r2b1_paid_${pi}`, "checkout.session.completed", {
      id: ord.order.external_id,
      payment_intent: pi,
      payment_status: "paid",
      amount_total: 1000,
      currency: "usd",
      metadata: { order_id: ord.order.id },
    });
    expect((await svc.handleWebhook("stripe", paidEv.raw, paidEv.headers)).applied).toBe(true);

    const re1 = `re_r2b1_1_${pi}`;
    const re2 = `re_r2b1_2_${pi}`;
    setStripeChargeRefunds(ch, [
      { id: re1, status: "succeeded", amount: 400, currency: "usd", created: 100 },
    ]);
    const chg1 = stripeEvent(`evt_r2b1_chg1_${pi}`, "charge.refunded", {
      id: ch,
      payment_intent: pi,
      currency: "usd",
      amount_refunded: 400,
    });
    expect((await svc.handleWebhook("stripe", chg1.raw, chg1.headers)).applied).toBe(true);
    expect((await redis.inspectOrgState(orgId))?.availAtoms).toBe(6_000_000_000n);

    const refCreated1 = stripeEvent(`evt_r2b1_rc1_${pi}`, "refund.created", {
      id: re1,
      status: "succeeded",
      amount: 400,
      currency: "usd",
      payment_intent: pi,
    });
    expect((await svc.handleWebhook("stripe", refCreated1.raw, refCreated1.headers)).applied).toBe(
      false,
    );
    expect((await redis.inspectOrgState(orgId))?.availAtoms).toBe(6_000_000_000n);
    const rowsAfter1 = await db<{ external_refund_id: string; fiat_cents: number }[]>`
      SELECT external_refund_id, fiat_cents FROM public.payment_refunds WHERE payment_order_id = ${ord.order.id}::uuid ORDER BY created_at ASC
    `;
    expect([...rowsAfter1]).toEqual([{ external_refund_id: re1, fiat_cents: 400 }]);
    await assertConserved();

    setStripeChargeRefunds(ch, [
      { id: re2, status: "succeeded", amount: 400, currency: "usd", created: 200 },
      { id: re1, status: "succeeded", amount: 400, currency: "usd", created: 100 },
    ]);
    const chg2 = stripeEvent(`evt_r2b1_chg2_${pi}`, "charge.refunded", {
      id: ch,
      payment_intent: pi,
      currency: "usd",
      amount_refunded: 800,
    });
    expect((await svc.handleWebhook("stripe", chg2.raw, chg2.headers)).applied).toBe(true);
    expect((await redis.inspectOrgState(orgId))?.availAtoms).toBe(2_000_000_000n);

    const refUpdated2 = stripeEvent(`evt_r2b1_ru2_${pi}`, "refund.updated", {
      id: re2,
      status: "succeeded",
      amount: 400,
      currency: "usd",
      payment_intent: pi,
    });
    expect((await svc.handleWebhook("stripe", refUpdated2.raw, refUpdated2.headers)).applied).toBe(
      false,
    );
    expect((await redis.inspectOrgState(orgId))?.availAtoms).toBe(2_000_000_000n);
    const rowsAfter2 = await db<{ external_refund_id: string; fiat_cents: number }[]>`
      SELECT external_refund_id, fiat_cents FROM public.payment_refunds WHERE payment_order_id = ${ord.order.id}::uuid ORDER BY external_refund_id ASC
    `;
    expect([...rowsAfter2]).toEqual([
      { external_refund_id: re1, fiat_cents: 400 },
      { external_refund_id: re2, fiat_cents: 400 },
    ]);
    await assertConserved();
  });

  test("R2b-3: compensateFailedRefund skips resurrecting grants expired in flight so expireDueGrants never hits 23505 and I1-I6 stay 0", async () => {
    const { db, redis, buildService, seedOrg, stripeEvent, assertConserved } = getCtx();
    const svc = buildService();
    const referrer = await seedOrg("USD");
    const referee = await seedOrg("USD", referrer.orgId);
    const ord = await svc.createTopupOrder("stripe", {
      organizationId: referee.orgId,
      fiatCurrency: "USD",
      fiatAmountCents: 1000,
      bonusAtoms: 2_000_000_000n,
    });
    const pi = `pi_r2b3_${ord.order.id.slice(0, 8)}`;
    const paidEv = stripeEvent(`evt_r2b3_paid_${pi}`, "checkout.session.completed", {
      id: ord.order.external_id,
      payment_intent: pi,
      payment_status: "paid",
      amount_total: 1000,
      currency: "usd",
      metadata: { order_id: ord.order.id },
    });
    const bonusExp = new Date(Date.now() + 60_000).toISOString();
    const paidRes = await svc.handleWebhook("stripe", paidEv.raw, paidEv.headers, {
      bonusExpiresAt: bonusExp,
    });
    expect(paidRes.applied).toBe(true);
    expect(paidRes.referralRewardId).toBeTruthy();

    const [bonusGrant] = await db<{ id: string }[]>`
      SELECT id FROM public.wallet_grants WHERE organization_id = ${referee.orgId}::uuid AND source = 'TOPUP_BONUS' AND reference_id = ${ord.order.id}
    `;
    const [refGrant] = await db<{ id: string }[]>`
      SELECT wallet_grant_id AS id FROM public.referral_rewards WHERE id = ${paidRes.referralRewardId!}::uuid
    `;
    await db`UPDATE public.wallet_grants SET expires_at = ${bonusExp}::timestamptz WHERE id = ${refGrant!.id}::uuid`;

    const inflightFailAdapter = createStripeAdapter({
      secretKey: "sk_test_r2b3",
      webhookSecret: "whsec_unused",
      http: {
        fetchFn: async () => {
          await db`UPDATE public.wallet_grants SET expires_at = now() - interval '1 second' WHERE id IN (${bonusGrant!.id}::uuid, ${refGrant!.id}::uuid)`;
          const expRes = await expireDueGrants(db, redis);
          expect(expRes.expiredGrantCount).toBe(2);
          return new Response("psp rejection", { status: 400 });
        },
      },
    });

    await expect(
      initiateOrderRefund(db, redis, {
        paymentOrderId: ord.order.id,
        fiatCents: 500,
        kind: "REFUND",
        reason: "in-flight grant expiry compensation",
        idempotencyKey: `idem-r2b3-${pi}`,
        adapter: inflightFailAdapter,
      }),
    ).rejects.toMatchObject({ code: "STRIPE_API_ERROR" });

    const grantsAfter = await db<
      { id: string; remaining_atoms: string; expired_at: unknown }[]
    >`SELECT id, remaining_atoms::text, expired_at FROM public.wallet_grants WHERE id IN (${bonusGrant!.id}::uuid, ${refGrant!.id}::uuid)`;
    expect(grantsAfter).toHaveLength(2);
    for (const g of grantsAfter) {
      expect(g.remaining_atoms).toBe("0");
      expect(g.expired_at).not.toBeNull();
    }
    expect((await redis.inspectOrgState(referee.orgId))?.availAtoms).toBe(10_000_000_000n);
    expect((await redis.inspectOrgState(referrer.orgId))?.availAtoms).toBe(0n);

    const secondExpire = await expireDueGrants(db, redis);
    expect(secondExpire.expiredGrantCount).toBe(0);
    await assertConserved();
  });
}
