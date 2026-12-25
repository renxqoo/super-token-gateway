import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  auditBillingConservation,
  hydrateMemberAllocation,
  reconcileAsyncTaskRefund,
  reconcileQuotaCache,
  refundUsageCharge,
  settleChargeBatch,
  switchOrganizationCurrency,
  upsertMemberAllocation,
} from "@gateway/billing";
import { fastUuidV7 } from "@gateway/db";
import {
  createTopupOrder,
  handlePaymentWebhook,
  PaymentError,
  type PaymentAdapter,
} from "@gateway/payments";
import { verifier } from "@gateway/runtime";
import { createWorkerRunner } from "../../apps/worker/src/index.ts";
import { expectJson } from "./v6-console-test-harness.ts";
import {
  createR4SecurityFixture,
  R4_KEY_PEPPER,
  R4_REDIS_PREFIX,
  type R4SecurityFixture,
} from "./v6-r4-security-fixture.ts";

let f!: R4SecurityFixture;

beforeAll(async () => {
  f = await createR4SecurityFixture();
});

afterAll(async () => {
  await f?.stop();
});

function createMockStripeAdapter(orderIdRef: { id: string }): PaymentAdapter {
  return {
    provider: "stripe",
    ackResponse: { status: 200, contentType: "application/json", body: '{"received":true}' },
    async createCheckout(input) {
      return {
        externalId: `cs_r4_${input.orderId}`,
        checkoutUrl: `https://checkout.stripe.com/c/pay/cs_r4_${input.orderId}`,
      };
    },
    async verifyWebhook() {
      return {
        type: "order.paid",
        provider: "stripe",
        orderId: orderIdRef.id,
        externalId: `cs_r4_${orderIdRef.id}`,
        fiatCurrency: "USD",
        fiatAmountCents: 1000,
      };
    },
    async refund() {
      throw new Error("unused");
    },
  };
}

describe("R4 Backend Security & Financial Integrity Integration Regressions (C1-C2, H1-H4, M1-M3)", () => {
  test("C1 symptom: concurrent createTopupOrder and switchOrganizationCurrency create mismatched credit_currency or fulfill wrong-currency order", async () => {
    const orderRef = { id: "" };
    const adapter = createMockStripeAdapter(orderRef);

    for (let i = 0; i < 6; i++) {
      const org = await f.seedOrgWithKey({ name: `c1-race-${i}`, currency: "USD" });
      const [topupRes, switchRes] = await Promise.allSettled([
        createTopupOrder(f.db, adapter, {
          organizationId: org.orgId,
          fiatCurrency: "USD",
          fiatAmountCents: 1000,
          returnUrl: "https://app.example.com/ok",
          cancelUrl: "https://app.example.com/cancel",
        }),
        switchOrganizationCurrency(f.db, f.quotaGuard, {
          organizationId: org.orgId,
          newCurrency: "CNY",
        }),
      ]);
      const [orgRow] = await f.db<{ settlement_currency: string }[]>`
        SELECT settlement_currency FROM public.organizations WHERE id = ${org.orgId}::uuid
      `;
      const orders = await f.db<{ credit_currency: string }[]>`
        SELECT credit_currency FROM public.payment_orders WHERE organization_id = ${org.orgId}::uuid
      `;
      for (const ord of orders) {
        expect(ord.credit_currency).toBe(orgRow!.settlement_currency);
      }
      if (topupRes.status === "fulfilled" && switchRes.status === "fulfilled") {
        expect(orders[0]?.credit_currency).toBe("CNY");
      }
    }

    const trigOrg = await f.seedOrgWithKey({ name: "c1-trigger", currency: "USD" });
    let trigCode = "";
    try {
      await f.db`
        INSERT INTO public.payment_orders (
          id, organization_id, kind, provider, fiat_currency, fiat_amount_cents,
          credit_currency, credit_atoms, bonus_atoms, status
        )
        VALUES (
          ${fastUuidV7()}::uuid, ${trigOrg.orgId}::uuid, 'TOPUP', 'stripe', 'USD', 1000,
          'CNY', 10000000000, 0, 'PENDING'
        )
      `;
    } catch (err) {
      trigCode =
        (err as { errno?: string; code?: string }).errno ??
        (err as { code?: string }).code ??
        String(err);
    }
    expect(trigCode).toBe("23514");

    const mismatchOrg = await f.seedOrgWithKey({ name: "c1-webhook-mismatch", currency: "USD" });
    const created = await createTopupOrder(f.db, adapter, {
      organizationId: mismatchOrg.orgId,
      fiatCurrency: "USD",
      fiatAmountCents: 1000,
      returnUrl: "https://app.example.com/ok",
      cancelUrl: "https://app.example.com/cancel",
    });
    orderRef.id = created.order.id;
    let updateTrigCode = "";
    try {
      await f.db`
        UPDATE public.payment_orders
        SET credit_currency = 'CNY'
        WHERE id = ${created.order.id}::uuid
      `;
    } catch (err) {
      updateTrigCode =
        (err as { errno?: string; code?: string }).errno ??
        (err as { code?: string }).code ??
        String(err);
    }
    expect(updateTrigCode).toBe("23514");

    await f.db.unsafe(
      "ALTER TABLE public.payment_orders DISABLE TRIGGER payment_orders_enforce_credit_currency",
    );
    try {
      await f.db`
        UPDATE public.payment_orders
        SET credit_currency = 'CNY'
        WHERE id = ${created.order.id}::uuid
      `;
    } finally {
      await f.db.unsafe(
        "ALTER TABLE public.payment_orders ENABLE TRIGGER payment_orders_enforce_credit_currency",
      );
    }

    let webhookErr: unknown = null;
    try {
      await handlePaymentWebhook(f.db, f.quotaGuard, adapter, new Uint8Array(), new Headers());
    } catch (err) {
      webhookErr = err;
    }
    expect(webhookErr).toBeInstanceOf(PaymentError);
    expect((webhookErr as PaymentError).code).toBe("CURRENCY_MISMATCH");
    expect((webhookErr as PaymentError).statusCode).toBe(409);
    expect(await f.getWalletCashAtoms(mismatchOrg.orgId)).toBe(0n);
  });

  test("C2 symptom: MEMBER creates unbound API key, loosens limits via PATCH, or keeps using deleted-member API key", async () => {
    const owner = await f.registerUser("c2-owner@example.test", "C2 Owner");
    const member = await f.registerUser("c2-member@example.test", "C2 Member");
    const funded = await f.seedOrgWithKey({
      name: "c2-team-funded",
      currency: "USD",
      topupAtoms: 1_000_000_000n,
      kind: "TEAM",
    });
    await f.db`
      INSERT INTO public.org_members (organization_id, user_id, role)
      VALUES
        (${funded.orgId}::uuid, ${owner.userId}::uuid, 'OWNER'),
        (${funded.orgId}::uuid, ${member.userId}::uuid, 'MEMBER')
    `;
    await upsertMemberAllocation(f.db, f.quotaGuard, {
      organizationId: funded.orgId,
      userId: member.userId,
      allocatedAtoms: 500_000_000n,
    });

    const explicitNullRes = await f.clientReq(
      "POST",
      `/api/v1/orgs/${funded.orgId}/api-keys`,
      member.cookie,
      { name: "bypass-null", member_user_id: null },
    );
    expect(explicitNullRes.status).toBe(403);

    const otherUserRes = await f.clientReq(
      "POST",
      `/api/v1/orgs/${funded.orgId}/api-keys`,
      member.cookie,
      { name: "bypass-owner", member_user_id: owner.userId },
    );
    expect(otherUserRes.status).toBe(403);

    const created = await expectJson<{
      api_key: { id: string; member_user_id: string | null };
      secret_key: string;
    }>(
      await f.clientReq("POST", `/api/v1/orgs/${funded.orgId}/api-keys`, member.cookie, {
        name: "member-default-key",
      }),
      201,
    );
    expect(created.api_key.member_user_id).toBe(member.userId);
    const memberKeyId = created.api_key.id;
    const memberSecret = created.secret_key;

    await expectJson(
      await f.clientReq(
        "PATCH",
        `/api/v1/orgs/${funded.orgId}/api-keys/${memberKeyId}`,
        owner.cookie,
        {
          spend_limit_atoms: "100000000",
          spend_limit_window: "DAILY",
          rpm_limit: 5,
          tpm_limit: 50000,
          max_concurrency: 2,
          allowed_models: ["gpt-r4"],
        },
      ),
      200,
    );

    for (const forbiddenPatch of [
      { member_user_id: null },
      { member_user_id: owner.userId },
      { spend_limit_atoms: null },
      { spend_limit_atoms: "200000000" },
      { spend_limit_window: "MONTHLY" },
      { rpm_limit: null },
      { rpm_limit: 10 },
      { tpm_limit: 60000 },
      { max_concurrency: 5 },
      { allowed_models: null },
      { allowed_models: ["gpt-r4", "gpt-fb-r4"] },
    ]) {
      const patchRes = await f.clientReq(
        "PATCH",
        `/api/v1/orgs/${funded.orgId}/api-keys/${memberKeyId}`,
        member.cookie,
        forbiddenPatch,
      );
      expect(patchRes.status).toBe(403);
    }

    const okRename = await f.clientReq(
      "PATCH",
      `/api/v1/orgs/${funded.orgId}/api-keys/${memberKeyId}`,
      member.cookie,
      { name: "member-renamed" },
    );
    expect(okRename.status).toBe(200);

    const beforeRemove = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${memberSecret}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ model: "gpt-r4", messages: [{ role: "user", content: "hi" }] }),
    });
    expect(beforeRemove.status).toBe(200);
    await beforeRemove.arrayBuffer();
    await f.gateway.deps.settlementBatcher.drain();

    const delMember = await f.clientReq(
      "DELETE",
      `/api/v1/orgs/${funded.orgId}/members/${member.userId}`,
      owner.cookie,
    );
    expect(delMember.status).toBe(200);

    const memberHash = verifier(memberSecret, R4_KEY_PEPPER);
    expect(await f.quotaGuard.isKeyRevoked(memberHash)).toBe(true);

    const afterRemove = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${memberSecret}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ model: "gpt-r4", messages: [{ role: "user", content: "after" }] }),
    });
    expect(afterRemove.status).toBe(401);
  });

  test("H1 symptom: revoked member allocation with stale Redis cache evades conservation audit and fails to heal via reconcile or settlement", async () => {
    const org = await f.seedOrgWithKey({
      name: "h1-revoked-sync",
      currency: "USD",
      topupAtoms: 1_000_000_000n,
      kind: "TEAM",
    });
    const u1 = fastUuidV7();
    const u2 = fastUuidV7();
    await f.db`
      INSERT INTO public.users (id, email, name)
      VALUES
        (${u1}::uuid, ${`h1-u1-${u1.slice(-6)}@example.test`}, 'H1 U1'),
        (${u2}::uuid, ${`h1-u2-${u2.slice(-6)}@example.test`}, 'H1 U2')
    `;
    await f.db`
      INSERT INTO public.org_members (organization_id, user_id, role)
      VALUES
        (${org.orgId}::uuid, ${u1}::uuid, 'MEMBER'),
        (${org.orgId}::uuid, ${u2}::uuid, 'MEMBER')
    `;
    await upsertMemberAllocation(f.db, f.quotaGuard, {
      organizationId: org.orgId,
      userId: u1,
      allocatedAtoms: 100_000_000n,
    });
    await upsertMemberAllocation(f.db, f.quotaGuard, {
      organizationId: org.orgId,
      userId: u2,
      allocatedAtoms: 100_000_000n,
    });

    await f.db`
      UPDATE public.enterprise_member_allocations
      SET revoked_at = now(), allocation_version = allocation_version + 1
      WHERE organization_id = ${org.orgId}::uuid AND user_id = ${u1}::uuid AND revoked_at IS NULL
    `;

    const staleBefore = await f.quotaGuard.inspectMemberAllocation(org.orgId, u1);
    expect(staleBefore?.revoked).toBe(false);

    const badAudit = await auditBillingConservation(f.db, f.quotaGuard);
    expect(badAudit.ok).toBe(false);
    expect(
      badAudit.violations.some((v) => v.includes(`I6 member stale_revoked=${org.orgId}:${u1}`)),
    ).toBe(true);

    await reconcileQuotaCache(f.db, f.quotaGuard);
    const healedByReconcile = await f.quotaGuard.inspectMemberAllocation(org.orgId, u1);
    expect(healedByReconcile?.revoked).toBe(true);

    await f.db`
      UPDATE public.enterprise_member_allocations
      SET revoked_at = now(), allocation_version = allocation_version + 1
      WHERE organization_id = ${org.orgId}::uuid AND user_id = ${u2}::uuid AND revoked_at IS NULL
    `;
    expect((await f.quotaGuard.inspectMemberAllocation(org.orgId, u2))?.revoked).toBe(false);

    const settled = await settleChargeBatch(f.db, [
      {
        requestId: fastUuidV7(),
        organizationId: org.orgId,
        apiKeyId: org.keyId,
        memberUserId: u2,
        modelId: f.defaultModelId,
        channelId: f.defaultChannelId,
        operation: "chat",
        status: "SETTLED",
        customerCurrency: "USD",
        customerCostAtoms: 10_000n,
      },
    ]);
    const u2Snap = settled.memberAllocationSnapshots.get(`${org.orgId}:${u2}`);
    expect(u2Snap?.revoked).toBe(true);
    await f.quotaGuard.syncSettleBatch(
      settled.items.map((r) => ({
        organizationId: r.organizationId,
        requestId: r.requestId,
        orgBalance: settled.orgSnapshots.get(r.organizationId)!,
        memberAllocation: u2Snap ?? null,
      })),
    );
    expect((await f.quotaGuard.inspectMemberAllocation(org.orgId, u2))?.revoked).toBe(true);
    await f.assertConserved();
  });

  test("H2 symptom: concurrent fallbacks under hourly subsidy cap overspend org balance or fail open when org is unhydrated", async () => {
    const org = await f.seedOrgWithKey({
      name: "h2-fb-race",
      currency: "USD",
      topupAtoms: 250_000_000n,
    });
    f.gateway.deps.subsidyTracker.clear();
    f.setPrimaryDelayMs(15);
    f.setExpensiveDelayMs(120);
    try {
      const makeReq = () =>
        fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${org.rawKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: "gpt-fb-r4",
            messages: [{ role: "user", content: "race fallback" }],
          }),
        });

      const [r1, r2] = await Promise.all([makeReq(), makeReq()]);
      const [t1, t2] = await Promise.all([r1.text(), r2.text()]);
      const statuses = [r1.status, r2.status].sort((a, b) => a - b);
      expect(statuses, `r1=${r1.status}:${t1} r2=${r2.status}:${t2}`).toEqual([200, 402]);
      await f.gateway.deps.settlementBatcher.drain();
      expect(await f.getWalletCashAtoms(org.orgId)).toBe(150_000_000n);

      const unhydOrg = await f.seedOrgWithKey({
        name: "h2-unhydrated",
        currency: "USD",
        topupAtoms: 500_000_000n,
      });
      f.setPrimaryDelayMs(0);
      f.setExpensiveDelayMs(0);
      f.setOnPrimaryBeforeFail(async () => {
        const routes =
          f.gateway.deps.snapshotStore.get().routesByModelId.get(f.fbNoSubModelId) ?? [];
        const expRoute = routes.find((r) => r.fallbackSubsidyPolicy?.enabled)!;
        f.gateway.deps.subsidyTracker.tryConsume(
          expRoute.fallbackSubsidyPolicy!,
          `${expRoute.id}:${unhydOrg.orgId}`,
          250_000_000n,
        );
        await f.rawRedis.del(`${R4_REDIS_PREFIX}:quota:org:${unhydOrg.orgId}`);
      });
      const rUnhyd = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${unhydOrg.rawKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: "gpt-fb-nosub",
          messages: [{ role: "user", content: "unhydrated fallback" }],
        }),
      });
      expect(rUnhyd.status).toBe(402);
      await rUnhyd.arrayBuffer();
      await reconcileQuotaCache(f.db, f.quotaGuard);
      await f.assertConserved();
    } finally {
      f.setPrimaryDelayMs(0);
      f.setExpensiveDelayMs(0);
      f.setOnPrimaryBeforeFail(null);
    }
  });

  test("H3 symptom: concurrent admin REFUND vs DENY split-brains MANUAL_REVIEW async task and partially refunded charge loops REFUND_EXCEEDS_CHARGE", async () => {
    const org = await f.seedOrgWithKey({
      name: "h3-async-refund",
      currency: "USD",
      topupAtoms: 5_000_000n,
    });

    const seedChargeAndTask = async (
      costAtoms: bigint,
      failureCategory: "UNKNOWN" | "UPSTREAM_SYSTEM",
      eligibility: "MANUAL_REVIEW" | "PENDING",
    ) => {
      const reqId = fastUuidV7();
      const settled = await settleChargeBatch(f.db, [
        {
          requestId: reqId,
          organizationId: org.orgId,
          apiKeyId: org.keyId,
          modelId: f.videoModelId,
          channelId: f.defaultChannelId,
          operation: "videos",
          status: "SETTLED",
          customerCurrency: "USD",
          customerCostAtoms: costAtoms,
        },
      ]);
      const orgSnap = settled.orgSnapshots.get(org.orgId)!;
      await f.quotaGuard.syncBalance(orgSnap);
      const chargeId = settled.items[0]!.chargeId!;
      const taskId = fastUuidV7();
      await f.db`
        INSERT INTO public.async_tasks (
          id, request_id, charge_id, organization_id, api_key_id, model_public_id,
          operation, upstream_task_id, status, failure_category, refund_eligibility, completed_at
        )
        VALUES (
          ${taskId}::uuid, ${reqId}::uuid, ${chargeId}::uuid, ${org.orgId}::uuid,
          ${org.keyId}::uuid, 'sora-r4', 'videos', ${`up-${taskId.slice(-6)}`},
          'FAILED', ${failureCategory}, ${eligibility}, now()
        )
      `;
      return { taskId, chargeId };
    };

    const raceCase = await seedChargeAndTask(1_000_000n, "UNKNOWN", "MANUAL_REVIEW");
    const cashBeforeRace = await f.getWalletCashAtoms(org.orgId);
    const [refRes, denyRes] = await Promise.all([
      f.adminReq("POST", `/admin/v1/async-tasks/${raceCase.taskId}/resolve`, {
        action: "REFUND",
        reason: "approve refund",
      }),
      f.adminReq("POST", `/admin/v1/async-tasks/${raceCase.taskId}/resolve`, {
        action: "DENY",
        reason: "deny refund",
      }),
    ]);
    const sorted = [refRes.status, denyRes.status].sort((a, b) => a - b);
    expect(sorted).toEqual([200, 409]);
    const [taskAfterRace] = await f.db<
      { refund_eligibility: string; refund_tx_id: string | null }[]
    >`
      SELECT refund_eligibility, refund_tx_id FROM public.async_tasks WHERE id = ${raceCase.taskId}::uuid
    `;
    const cashAfterRace = await f.getWalletCashAtoms(org.orgId);
    if (refRes.status === 200) {
      expect(taskAfterRace!.refund_eligibility).toBe("AUTO_REFUNDED");
      expect(taskAfterRace!.refund_tx_id).toBeTruthy();
      expect(cashAfterRace - cashBeforeRace).toBe(1_000_000n);
    } else {
      expect(taskAfterRace!.refund_eligibility).toBe("DENIED_POLICY_OR_CLIENT");
      expect(taskAfterRace!.refund_tx_id).toBeNull();
      expect(cashAfterRace).toBe(cashBeforeRace);
    }

    const partialCase = await seedChargeAndTask(1_000_000n, "UPSTREAM_SYSTEM", "PENDING");
    await refundUsageCharge(f.db, f.quotaGuard, {
      chargeId: partialCase.chargeId,
      amountAtoms: 400_000n,
      idempotencyKey: `partial-manual-${partialCase.chargeId}`,
      reason: "manual partial refund",
    });
    const cashBeforeReconcile = await f.getWalletCashAtoms(org.orgId);
    const reconciled = await reconcileAsyncTaskRefund(f.db, f.quotaGuard, partialCase.taskId);
    expect(reconciled).not.toBeNull();
    expect(reconciled!.refunded).toBe(true);
    expect(reconciled!.refundedAtoms).toBe(600_000n);
    expect(reconciled!.task.refund_eligibility).toBe("AUTO_REFUNDED");
    expect((await f.getWalletCashAtoms(org.orgId)) - cashBeforeReconcile).toBe(600_000n);

    const alreadyFull = await seedChargeAndTask(1_000_000n, "UPSTREAM_SYSTEM", "PENDING");
    await refundUsageCharge(f.db, f.quotaGuard, {
      chargeId: alreadyFull.chargeId,
      amountAtoms: 1_000_000n,
      idempotencyKey: `full-manual-${alreadyFull.chargeId}`,
      reason: "manual full refund",
    });
    const noLoop = await reconcileAsyncTaskRefund(f.db, f.quotaGuard, alreadyFull.taskId);
    expect(noLoop).not.toBeNull();
    expect(noLoop!.refunded).toBe(false);
    expect(noLoop!.refundedAtoms).toBe(0n);
    expect(noLoop!.task.refund_eligibility).toBe("NOT_APPLICABLE");

    await f.assertConserved();
  });

  test("H4 symptom: PRIVATE_UPSTREAM_CIDRS bleeds into customer alert webhook validation and worker delivery", async () => {
    const user = await f.registerUser("h4-owner@example.test", "H4 Owner");
    const org = await f.seedOrgWithKey({ name: "h4-alerts", currency: "USD" });
    await f.db`
      INSERT INTO public.org_members (organization_id, user_id, role)
      VALUES (${org.orgId}::uuid, ${user.userId}::uuid, 'OWNER')
    `;

    const blockedRule = await f.clientReq("POST", `/api/v1/orgs/${org.orgId}/alerts`, user.cookie, {
      kind: "LOW_BALANCE",
      threshold_atoms: "100",
      webhook_url: "http://10.99.0.5/hook",
      enabled: true,
    });
    expect(blockedRule.status).toBe(400);
    const errJson = (await blockedRule.json()) as { error: { code: string } };
    expect(errJson.error.code).toBe("ssrf_blocked");

    const ruleId = fastUuidV7();
    const deliveryId = fastUuidV7();
    await f.db`
      INSERT INTO public.alert_rules (id, organization_id, kind, threshold_atoms, webhook_url, enabled)
      VALUES (${ruleId}::uuid, ${org.orgId}::uuid, 'LOW_BALANCE', 100, 'https://10.99.0.5/hook', true)
    `;
    await f.db`
      INSERT INTO public.alert_deliveries (
        id, rule_id, organization_id, channel, status, payload, attempts, next_attempt_at
      )
      VALUES (
        ${deliveryId}::uuid, ${ruleId}::uuid, ${org.orgId}::uuid, 'WEBHOOK', 'PENDING',
        '{"event":"alert.low_balance"}'::jsonb, 4, now() - interval '1 minute'
      )
    `;
    let fetchCalls = 0;
    const runner = createWorkerRunner({
      db: f.workerDb,
      quotaGuard: f.quotaGuard,
      privateUpstreamCidrs: ["10.99.0.0/24"],
      allowPrivateWebhooks: false,
      alertSigningSecret: "test-alert-secret",
      fetchImpl: (async () => {
        fetchCalls += 1;
        return new Response("ok", { status: 200 });
      }) as unknown as typeof fetch,
    });
    try {
      const tick = await runner.runOnce();
      expect(tick.isLeader).toBe(true);
    } finally {
      await runner.stop();
    }
    expect(fetchCalls).toBe(0);
    const [delRow] = await f.db<{ status: string; attempts: number; last_error: string | null }[]>`
      SELECT status, attempts, last_error FROM public.alert_deliveries WHERE id = ${deliveryId}::uuid
    `;
    expect(delRow!.status, JSON.stringify(delRow)).toBe("FAILED");
    expect(delRow!.attempts).toBe(5);
    expect(delRow!.last_error?.toLowerCase()).toContain("not permitted");
  });

  test("M1 symptom: cancelling video task calls upstream cancel before persisting USER_CANCELLED so concurrent poll auto-refunds", async () => {
    const org = await f.seedOrgWithKey({
      name: "m1-video-cancel",
      currency: "USD",
      topupAtoms: 2_000_000_000n,
    });
    const createRes = await fetch(`${f.gatewayOrigin}/v1/videos`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${org.rawKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ model: "sora-r4", prompt: "race cancel", seconds: 4 }),
    });
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { id: string };
    await f.gateway.deps.settlementBatcher.drain();
    const cashAfterCreate = await f.getWalletCashAtoms(org.orgId);
    expect(cashAfterCreate).toBe(1_000_000_000n);

    let enteredResolve!: () => void;
    let releaseResolve!: () => void;
    const cancelEntered = new Promise<void>((r) => {
      enteredResolve = r;
    });
    const releaseCancel = new Promise<void>((r) => {
      releaseResolve = r;
    });

    f.setOnVideoCancelGate(async (upId) => {
      f.videoStates.set(upId, { status: "failed", failure_category: "UPSTREAM_SYSTEM" });
      enteredResolve();
      await releaseCancel;
    });
    try {
      const cancelPromise = fetch(`${f.gatewayOrigin}/v1/videos/${created.id}/cancel`, {
        method: "POST",
        headers: { authorization: `Bearer ${org.rawKey}` },
      });
      await cancelEntered;

      const concurrentPoll = await fetch(`${f.gatewayOrigin}/v1/videos/${created.id}`, {
        headers: { authorization: `Bearer ${org.rawKey}` },
      });
      expect(concurrentPoll.status).toBe(200);
      const polled = (await concurrentPoll.json()) as {
        status: string;
        user_cancelled: boolean;
        refund_eligibility: string;
      };
      expect(polled.status).toBe("CANCELLED");
      expect(polled.user_cancelled).toBe(true);
      expect(polled.refund_eligibility).toBe("DENIED_USER_CANCELLED");

      releaseResolve();
      const cancelRes = await cancelPromise;
      expect(cancelRes.status).toBe(200);
      expect(await f.getWalletCashAtoms(org.orgId)).toBe(cashAfterCreate);
      await f.assertConserved();
    } finally {
      f.setOnVideoCancelGate(null);
    }
  });

  test("M2 symptom: org with both wildcard (*) and exact operation (chat) EXACT_PRICE overrides fails with 500 ambiguous_pricing", async () => {
    const org = await f.seedOrgWithKey({
      name: "m2-overrides",
      currency: "USD",
      topupAtoms: 1_000_000_000n,
    });
    const cardWildcard = fastUuidV7();
    const cardChat = fastUuidV7();
    await f.db`
      INSERT INTO public.price_versions (
        id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec,
        version, source, source_digest, effective_from
      )
      VALUES
        (
          ${cardWildcard}::uuid, ${f.defaultModelId}::uuid, '*', 'CUSTOMER', 'USD', 'PROVIDER_USAGE',
          ${f.db.json({ input_tokens: { numerator: "5000", denominator: "1" }, output_tokens: { numerator: "10000", denominator: "1" } })},
          '{}'::jsonb, '{}'::jsonb, 10, 'MANUAL', ${new Bun.CryptoHasher("sha256").update("m2-wild").digest("hex")}, now() - interval '1 hour'
        ),
        (
          ${cardChat}::uuid, ${f.defaultModelId}::uuid, 'chat', 'CUSTOMER', 'USD', 'PROVIDER_USAGE',
          ${f.db.json({ input_tokens: { numerator: "100", denominator: "1" }, output_tokens: { numerator: "200", denominator: "1" } })},
          '{}'::jsonb, '{}'::jsonb, 11, 'MANUAL', ${new Bun.CryptoHasher("sha256").update("m2-chat").digest("hex")}, now() - interval '1 hour'
        )
    `;
    await f.db`
      INSERT INTO public.org_pricing_overrides (
        id, organization_id, model_id, operation, override_kind, price_version_id, enabled
      )
      VALUES
        (${fastUuidV7()}::uuid, ${org.orgId}::uuid, ${f.defaultModelId}::uuid, '*', 'EXACT_PRICE', ${cardWildcard}::uuid, true),
        (${fastUuidV7()}::uuid, ${org.orgId}::uuid, ${f.defaultModelId}::uuid, 'chat', 'EXACT_PRICE', ${cardChat}::uuid, true)
    `;
    await f.gateway.deps.snapshotStore.reload();

    const chatRes = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${org.rawKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ model: "gpt-r4", messages: [{ role: "user", content: "m2" }] }),
    });
    expect(chatRes.status).toBe(200);
    await chatRes.arrayBuffer();
    await f.gateway.deps.settlementBatcher.drain();

    const [charge] = await f.db<{ customer_cost_atoms: string }[]>`
      SELECT customer_cost_atoms::text FROM public.usage_charges
      WHERE organization_id = ${org.orgId}::uuid
      ORDER BY created_at DESC LIMIT 1
    `;
    expect(charge!.customer_cost_atoms).toBe("20000");
    await f.assertConserved();
  });

  test("M3 symptom: GET /api/v1/orgs/:orgId/async-tasks and GET /v1/videos/:taskId leak upstream_task_id or raw upstream error payloads", async () => {
    const user = await f.registerUser("m3-owner@example.test", "M3 Owner");
    const org = await f.seedOrgWithKey({ name: "m3-sanitize", currency: "USD" });
    await f.db`
      INSERT INTO public.org_members (organization_id, user_id, role)
      VALUES (${org.orgId}::uuid, ${user.userId}::uuid, 'OWNER')
    `;

    const failedTaskId = fastUuidV7();
    const okTaskId = fastUuidV7();
    await f.db`
      INSERT INTO public.async_tasks (
        id, request_id, organization_id, api_key_id, model_public_id, operation,
        upstream_task_id, status, failure_category, refund_eligibility, result_json, completed_at
      )
      VALUES
        (
          ${failedTaskId}::uuid, ${fastUuidV7()}::uuid, ${org.orgId}::uuid, ${org.keyId}::uuid,
          'sora-r4', 'videos', 'secret_up_fail_1', 'FAILED', 'UPSTREAM_SYSTEM', 'DENIED_POLICY_OR_CLIENT',
          ${f.db.json({ id: "secret_up_fail_1", upstream_task_id: "secret_up_fail_1", error: { message: "cuda stack" }, channel_id: "ch-priv", provider: "vendor-x" })},
          now()
        ),
        (
          ${okTaskId}::uuid, ${fastUuidV7()}::uuid, ${org.orgId}::uuid, ${org.keyId}::uuid,
          'sora-r4', 'videos', 'secret_up_ok_2', 'SUCCEEDED', NULL, 'NOT_APPLICABLE',
          ${f.db.json({ id: "secret_up_ok_2", upstream_task_id: "secret_up_ok_2", provider: "vendor-x", video_url: "https://cdn.example.test/ok.mp4" })},
          now()
        )
    `;

    const consoleList = await expectJson<{
      items: { id: string; status: string; result_json: Record<string, unknown> }[];
    }>(await f.clientReq("GET", `/api/v1/orgs/${org.orgId}/async-tasks`, user.cookie), 200);
    const cFailed = consoleList.items.find((t) => t.id === `task_${failedTaskId}`)!;
    const cOk = consoleList.items.find((t) => t.id === `task_${okTaskId}`)!;
    expect(cFailed.result_json).toEqual({});
    expect(cOk.result_json).toEqual({ video_url: "https://cdn.example.test/ok.mp4" });

    const gwFail = await fetch(`${f.gatewayOrigin}/v1/videos/task_${failedTaskId}`, {
      headers: { authorization: `Bearer ${org.rawKey}` },
    });
    expect(gwFail.status).toBe(200);
    const gwFailBody = (await gwFail.json()) as { result: Record<string, unknown> };
    expect(gwFailBody.result).toEqual({});

    const gwOk = await fetch(`${f.gatewayOrigin}/v1/videos/task_${okTaskId}`, {
      headers: { authorization: `Bearer ${org.rawKey}` },
    });
    expect(gwOk.status).toBe(200);
    const gwOkBody = (await gwOk.json()) as { result: Record<string, unknown> };
    expect(gwOkBody.result).toEqual({ video_url: "https://cdn.example.test/ok.mp4" });

    const snap = await hydrateMemberAllocation(f.db, org.orgId, user.userId);
    expect(snap.revoked).toBe(true);
  });
});
