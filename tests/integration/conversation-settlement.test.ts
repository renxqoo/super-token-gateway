import { createLedgerEngine } from "@gateway/ledger";
import { expect, test } from "bun:test";
import { createConversationFixture } from "./conversation-settlement-fixture.ts";
import { db, fakeUpstream, registerRoutingFixture } from "./smart-routing-fixture.ts";

registerRoutingFixture();

test.each(["PLATFORM", "BILLING_ACCOUNT", "SUPPLIER"])(
  "a single enforced %s limit rejects one atom over budget and allows settlement at the limit",
  async (scope) => {
    const p = await createConversationFixture();
    const id =
      scope === "PLATFORM" ? "*" : scope === "SUPPLIER" ? p.supplierId : p.f.billingAccountId;
    try {
      await db`INSERT INTO public.inference_risk_limits(scope,scope_id,currency,mode,max_request_atoms,max_exposure_atoms)
        VALUES (${scope},${id},'USD','ENFORCE',319,1000000000)`;
      const denied = await p.f.chat(false);
      expect(denied.status).toBe(503);
      expect(await denied.json()).toMatchObject({ error: { code: "risk_budget_exhausted" } });
      expect(p.upstream.calls()).toBe(0);
      await db`UPDATE public.inference_risk_limits SET max_request_atoms=320
        WHERE scope=${scope} AND scope_id=${id} AND currency='USD'`;
      const allowed = await p.f.chat(false);
      expect(allowed.status, await allowed.text()).toBe(200);
      const hold = await p.delivered(allowed.headers.get("x-request-id")!);
      expect(hold.heldAtoms).toBe("25");
      expect(p.upstream.calls()).toBe(1);
    } finally {
      await db`DELETE FROM public.inference_risk_limits WHERE scope=${scope} AND scope_id=${id} AND currency='USD'`;
      await p.close();
    }
  },
);

test.each([false, true])(
  "Chat without a cache breakdown delivers and releases excess by default, stream=%s",
  async (stream) => {
    const p = await createConversationFixture();
    try {
      const res = await p.f.chat(stream, undefined, { key: "pending" });
      const id = res.headers.get("x-request-id")!;
      const body = await res.text();
      expect(res.status, body).toBe(200);
      expect(body).toContain("missing-partition");
      expect(res.headers.has("x-gateway-cost-decimal")).toBe(false);
      if (stream) expect(body.trimEnd()).toEndWith("data: [DONE]");
      else expect(res.headers.get("x-gateway-billing-status")).toBe("pending");
      const hold = await p.delivered(id);
      expect(hold.state).toBe("UNKNOWN");
      expect(hold.heldAtoms).toBe("25");
      expect(hold.deliveryWrite).toMatchObject({
        write_result: "completed",
        original_held_atoms: "320",
        transport: stream ? "sse" : "json",
        prompt_tokens: "10",
        output_tokens: "5",
      });
      expect(hold.customerDeadlineAt).toBeTruthy();
      expect((await p.read(id)).charge).toBeNull();
      const replay = await p.f.chat(stream, undefined, { key: "pending" });
      expect(replay.status, await replay.text()).toBe(409);
      expect(replay.headers.get("x-should-retry")).toBe("false");
      expect(p.upstream.calls()).toBe(1);
    } finally {
      await p.close();
    }
  },
);

test.each([false, true])(
  "a supplier receipt before delivery charges only once and only without conflicting evidence (conflict=%s)",
  async (conflict) => {
    const p = await createConversationFixture();
    try {
      const response = await p.f.chat(false);
      const request_id = response.headers.get("x-request-id")!;
      const { ledger } = p.runtime;
      const hold = (await p.read(request_id)).hold!;
      expect(hold.deliveryWrite?.write_result).toBe("pending");
      const attempt = hold.supplierHolds[0]!;
      const receipt = {
        request_id,
        attempt_id: attempt.attempt_id,
        channel_id: p.channelId,
        account_id: p.supplierId,
        currency: "USD",
        provider_request_id: attempt.provider_request_id ?? "external",
        match_reason: "isolated fixture",
        actor: "supplier",
        evidence_ref: request_id,
        verdict: "FINAL" as const,
        supplier_cost_atoms: "9",
        customer_usage: { input_tokens: "4", cached_input_tokens: "6", output_tokens: "5" },
      };
      expect(await ledger.submitReconciliationReceipt(receipt)).toMatchObject({
        status: "accepted",
      });
      await ledger.processReconciliation(5);
      const before = await p.read(request_id);
      expect(before.charge).toBeNull();
      expect(before.hold!.supplierHolds[0]!.state).toBe("SETTLED");
      expect(
        await ledger.confirmDelivery(
          request_id,
          attempt.attempt_id,
          hold.deliveryWrite!.pending_sequence + 1,
          "completed",
        ),
      ).toBe(false);
      if (conflict)
        expect(
          await ledger.submitReconciliationReceipt({
            ...receipt,
            customer_usage: { input_tokens: "5", cached_input_tokens: "5", output_tokens: "5" },
          }),
        ).toMatchObject({ status: "receipt_conflict" });
      expect(await response.text()).toContain("missing-partition");
      await p.delivered(request_id);
      await ledger.processReconciliation(5);
      if (conflict) {
        expect((await p.read(request_id)).charge).toBeNull();
        expect((await ledger.getSupplierBalance(p.supplierId, "USD")).spent_atoms).toBe("9");
        expect(
          (await ledger.queryReconciliationCases({ request_id, filter: "review" })).data[0]
            ?.receipts[0]?.state,
        ).toBe("REVIEW");
        return;
      }
      expect((await p.read(request_id)).charge).toMatchObject({
        customerAtoms: "21",
        supplierCostAtoms: "9",
      });
      expect(await ledger.submitReconciliationReceipt(receipt)).toMatchObject({
        status: "replayed",
      });
      await ledger.processReconciliation(5);
      expect((await ledger.getSupplierBalance(p.supplierId, "USD")).spent_atoms).toBe("9");
      expect(await p.f.charges()).toMatchObject({ n: 1 });
      expect(await ledger.auditConservation()).toMatchObject({ ok: true });
    } finally {
      await p.close();
    }
  },
);

test.each(["cancel", "timeout", "complete"] as const)(
  "charged JSON delivery %s preserves the charge and records the actual handoff",
  async (mode) => {
    const p = await createConversationFixture();
    try {
      p.upstream.set({
        unaryBody: {
          choices: [
            { index: 0, message: { role: "assistant", content: "reply" }, finish_reason: "stop" },
          ],
          usage: {
            prompt_tokens: 10,
            prompt_cache_hit_tokens: 6,
            completion_tokens: 5,
            total_tokens: 15,
          },
        },
      });
      const res = await p.f.chat(false);
      const id = res.headers.get("x-request-id")!;
      const before = await p.read(id);
      expect(before.charge?.customerAtoms).toBe("21");
      expect(before.hold!.deliveryWrite?.write_result).toBe("pending");
      if (mode === "timeout") {
        await db`UPDATE public.billing_holds SET delivery_confirmation_due_at=clock_timestamp() WHERE request_id=${id}`;
        await p.runtime.ledger.processReconciliation(5);
      }
      if (mode === "cancel") await res.body!.cancel();
      else await res.text();
      const after = await p.delivered(id);
      expect(after.deliveryWrite?.write_result).toBe(
        mode === "cancel" ? "failed" : mode === "complete" ? "completed" : "unconfirmed",
      );
      expect(after.deliveryReview?.reason).toBe(mode === "complete" ? undefined : "UNCONFIRMED");
      expect((await p.read(id)).charge?.customerAtoms).toBe("21");
    } finally {
      await p.close();
    }
  },
);

test("concurrent deadline sweeps release only the customer and late supplier evidence never recharges", async () => {
  const p = await createConversationFixture();
  try {
    const res = await p.f.chat(false);
    const request_id = res.headers.get("x-request-id")!;
    await res.text();
    const hold = await p.delivered(request_id);
    const attempt = hold.supplierHolds[0]!;
    const { ledger } = p.runtime;
    await db`UPDATE public.billing_holds SET customer_deadline_at=clock_timestamp() WHERE request_id=${request_id}`;
    await Promise.all([ledger.processReconciliation(8), ledger.processReconciliation(8)]);
    const expired = (await p.read(request_id)).hold!;
    expect(expired.state).toBe("RELEASED");
    expect(expired.supplierHolds[0]?.state).toBe("UNKNOWN");
    expect(
      await ledger.submitReconciliationReceipt({
        request_id,
        attempt_id: attempt.attempt_id,
        channel_id: p.channelId,
        account_id: p.supplierId,
        currency: "USD",
        provider_request_id: attempt.provider_request_id ?? "late",
        match_reason: "isolated fixture",
        actor: "supplier",
        evidence_ref: request_id,
        verdict: "FINAL",
        supplier_cost_atoms: "17",
        customer_usage: { input_tokens: "4", cached_input_tokens: "6", output_tokens: "5" },
      }),
    ).toMatchObject({ status: "accepted" });
    await ledger.processReconciliation(8);
    expect((await p.read(request_id)).charge).toBeNull();
    expect((await ledger.getSupplierBalance(p.supplierId, "USD")).spent_atoms).toBe("17");
    expect(await ledger.auditConservation()).toMatchObject({ ok: true });
  } finally {
    await p.close();
  }
});

test.each(["none", "required", "response id", "channel required"] as const)(
  "a partial release preserves the original waiver threshold and respects supplier evidence (%s)",
  async (evidence) => {
    const p = await createConversationFixture({
      ...(evidence === "channel required" && {
        channelConfig: { reconciliation_evidence_required: true },
      }),
      adapterOverrides:
        evidence === "channel required"
          ? { reconciliation_evidence_required: false }
          : evidence === "required"
            ? { reconciliation_evidence_required: true }
            : evidence === "response id"
              ? { reconciliation_response_id_path: "id", reconciliation_evidence_required: false }
              : {},
    });
    try {
      const { ledger } = p.runtime;
      const billing_account_id = p.f.billingAccountId;
      const policy = {
        channel_id: p.channelId,
        billing_account_id,
        supplier_currency: "USD",
        enabled: true,
        include_historical: false,
        age_seconds: 300,
        max_customer_atoms: "25",
        limit_atoms: "1000000",
      };
      await ledger.putReconciliationBudget("USD", "1000000");
      await ledger.putReconciliationPolicy(policy);
      const res = await p.f.chat(false);
      const request_id = res.headers.get("x-request-id")!;
      const before = (await p.read(request_id)).hold!;
      expect(BigInt(before.heldAtoms)).toBeGreaterThan(25n);
      await res.text();
      const hold = await p.delivered(request_id);
      expect(hold.heldAtoms, JSON.stringify(hold.deliveryWrite)).toBe("25");
      expect(hold.state).toBe("UNKNOWN");
      const wallet = await ledger.getWalletWithLots(billing_account_id, "USD");
      expect(wallet?.reservation_breakdown).toMatchObject({
        pending_atoms: "25",
        executing_atoms: "0",
      });
      expect((await p.read(request_id)).charge).toBeNull();
      const generation = await p.runtime.fetchPublic(
        new Request("http://gateway.local/v1/generation?id=" + request_id, {
          headers: { authorization: "Bearer " + p.f.key },
        }),
      );
      expect(await generation.json()).toMatchObject({
        data: {
          tokens_prompt: 10,
          tokens_completion: 5,
          tokens_cached: null,
          total_cost: null,
          total_cost_atoms: null,
          billing_explanation: {
            reserved_atoms: "25",
            charged_atoms: null,
            released_atoms: String(BigInt(before.heldAtoms) - 25n),
          },
        },
      });
      await db`UPDATE public.billing_holds SET reconciliation_started_at=now()-interval '5 minutes' WHERE request_id=${request_id}`;
      expect((await ledger.processReconciliation(5)).waivers).toBe(0);
      expect((await ledger.auditConservation()).ok).toBe(true);
      await ledger.putReconciliationPolicy({ ...policy, max_customer_atoms: before.heldAtoms });
      if (evidence !== "none") {
        expect((await ledger.processReconciliation(5)).waivers).toBe(0);
        expect((await p.read(request_id)).hold).toMatchObject({
          state: "UNKNOWN",
          heldAtoms: "25",
        });
        return;
      }
      expect((await ledger.processReconciliation(5)).waivers).toBe(1);
      expect((await ledger.processReconciliation(5)).waivers).toBe(0);
      const released = (await p.read(request_id)).hold!;
      expect(released.state).toBe("RELEASED");
      expect(released.supplierHolds[0]?.state).toBe("UNKNOWN");
      expect((await ledger.auditConservation()).ok).toBe(true);
    } finally {
      await p.close();
    }
  },
);

test("manual resolution rejects a stale decision or conflicting release and replays only the original operation", async () => {
  const p = await createConversationFixture();
  try {
    const { ledger } = p.runtime;
    const res = await p.f.chat(false);
    const request_id = res.headers.get("x-request-id")!;
    const stale = (await p.read(request_id)).hold!.meteringSequence;
    const decision = {
      request_id,
      action: "RELEASE" as const,
      actor: "finance",
      operation_id: crypto.randomUUID(),
      evidence_ref: "case-1",
      scope: "CUSTOMER" as const,
      reason: "Verified no customer liability",
      expected_sequence: stale,
    };
    await expect(ledger.resolveRequest(decision)).rejects.toMatchObject({
      code: "reconcile_required_conflict",
    });
    await res.text();
    const hold = await p.delivered(request_id);
    await expect(ledger.resolveRequest(decision)).rejects.toMatchObject({
      code: "reconcile_required_conflict",
    });
    const current = { ...decision, expected_sequence: hold.meteringSequence };
    await expect(ledger.resolveRequest({ ...current, scope: "ALL" })).rejects.toMatchObject({
      code: "reconcile_required_conflict",
    });
    expect(await ledger.resolveRequest(current)).toEqual({ replayed: false, state: "RELEASED" });
    expect(await ledger.resolveRequest(current)).toEqual({ replayed: true, state: "RELEASED" });
    await expect(ledger.resolveRequest({ ...current, reason: "different" })).rejects.toMatchObject({
      code: "reconcile_required_conflict",
    });
    expect((await p.read(request_id)).hold?.supplierHolds[0]?.state).toBe("UNKNOWN");
  } finally {
    await p.close();
  }
});

test.each([true, false])(
  "the gateway role releases only a proven excess without access to supplier evidence, totals=%s",
  async (totals) => {
    const p = await createConversationFixture();
    if (!totals)
      p.upstream.set({
        unaryBody: {
          choices: [
            { index: 0, message: { role: "assistant", content: "reply" }, finish_reason: "stop" },
          ],
        },
      });
    const connection = await db.reserve();
    const ledger = createLedgerEngine(connection, { enableLeases: false });
    try {
      const roles = await Bun.file(
        new URL("../../infra/postgres/roles.sql", import.meta.url),
      ).text();
      await connection.unsafe(
        roles.replace(/^\\set .*$/gm, "").replace(/^SELECT format\(.*\\gexec$/gm, ""),
      );
      const response = await p.f.chat(false);
      const id = response.headers.get("x-request-id")!;
      const before = (await p.read(id)).hold!;
      const delivery = before.deliveryWrite!;
      await connection`SET ROLE stg_data`;
      expect(
        await ledger.confirmDelivery(
          id,
          delivery.attempt_id,
          delivery.pending_sequence,
          "completed",
        ),
      ).toBe(true);
      await response.text();
      const after = await p.delivered(id);
      expect(after.heldAtoms).toBe(totals ? "25" : before.heldAtoms);
      expect(after.deliveryWrite?.write_result).toBe("completed");
    } finally {
      await connection`RESET ROLE`;
      await ledger.drain();
      connection.release();
      await p.close();
    }
  },
);

test("NOT_EXECUTED cannot clear a customer or supplier reservation after delivery was recorded", async () => {
  const p = await createConversationFixture();
  try {
    const response = await p.f.chat(false);
    const request_id = response.headers.get("x-request-id")!;
    await response.text();
    const hold = await p.delivered(request_id);
    const attempt = hold.supplierHolds[0]!;
    const { ledger } = p.runtime;
    expect(
      await ledger.submitReconciliationReceipt({
        request_id,
        attempt_id: attempt.attempt_id,
        channel_id: p.channelId,
        account_id: p.supplierId,
        currency: "USD",
        provider_request_id: attempt.provider_request_id ?? "conflict",
        match_reason: "isolated fixture",
        actor: "supplier",
        evidence_ref: request_id,
        verdict: "NOT_EXECUTED",
      }),
    ).toMatchObject({ status: "accepted" });
    await ledger.processReconciliation(5);
    const after = (await p.read(request_id)).hold!;
    expect(after.state).toBe("UNKNOWN");
    expect(after.supplierHolds[0]?.state).toBe("UNKNOWN");
    expect(
      (await ledger.queryReconciliationCases({ filter: "review", request_id })).data[0]?.receipts[0]
        ?.state,
    ).toBe("REVIEW");
  } finally {
    await p.close();
  }
});

test.each(["both", "primary only", "backup only"])(
  "failover keeps the original customer contract when paired evidence is required on %s",
  async (paired) => {
    const compatible = paired === "both";
    const backup = fakeUpstream("fallback");
    const p = await createConversationFixture({
      fallback: backup,
      adapterOverrides: (index) =>
        (index === 1 && paired === "primary only") || (index === 0 && paired === "backup only")
          ? { usage_cache_partition: { hit_field: "prompt_cache_hit_tokens" } }
          : {},
    });
    try {
      p.upstream.set({ status: 429 });
      const res = await p.f.chat(false);
      const body = await res.text();
      expect(p.upstream.calls(), body).toBe(1);
      expect(backup.calls(), body).toBe(compatible ? 1 : 0);
      if (compatible) {
        expect(res.status, body).toBe(200);
        const hold = await p.delivered(res.headers.get("x-request-id")!);
        expect(hold.customerDeadlineAt).toBeTruthy();
      } else expect(res.status).toBe(503);
    } finally {
      await p.close();
      await backup.server.stop(true);
    }
  },
);

test.each(["totals", "inferred prompt", "none", "cache writes"] as const)(
  "Chat SSE explicitly requesting usage gets accurate end frames or a terminal error (%s)",
  async (scenario) => {
    const p = await createConversationFixture();
    try {
      const usage =
        scenario === "none"
          ? undefined
          : {
              ...(scenario !== "inferred prompt" && { prompt_tokens: 10 }),
              completion_tokens: 5,
              total_tokens: 15,
              ...(scenario === "cache writes" && {
                prompt_tokens_details: { cache_write_tokens: 2 },
              }),
            };
      const frames = [
        {
          choices: [
            { index: 0, delta: { role: "assistant", content: "answer" }, finish_reason: "stop" },
          ],
        },
        ...(usage ? [{ choices: [], usage }] : []),
      ];
      p.upstream.set({
        streamFrames:
          frames.map((e) => "data: " + JSON.stringify(e) + "\n\n").join("") + "data: [DONE]\n\n",
      });
      const res = await p.f.chat(true, undefined, { includeUsage: scenario !== "cache writes" });
      const id = res.headers.get("x-request-id")!;
      const body = await res.text();
      if (scenario === "totals" || scenario === "inferred prompt") {
        expect(body, body).toContain('"prompt_tokens":10');
        expect(body).not.toContain("reasoning_tokens");
        expect(body, body).toContain('"total_tokens":15');
        expect(body).not.toContain("cached_tokens");
        expect(body.trimEnd()).toEndWith("data: [DONE]");
        expect((await p.delivered(id)).heldAtoms).toBe("25");
      } else {
        expect(body, body).toContain("invalid_upstream_usage");
        expect((await p.read(id)).hold?.deliveryWrite).toBeNull();
      }
      expect((await p.read(id)).charge).toBeNull();
    } finally {
      await p.close();
    }
  },
);

test("prepaid ceiling bounds a charge even when the actual supplier bill exceeds the estimate", async () => {
  const p = await createConversationFixture();
  try {
    p.upstream.set({
      unaryBody: {
        choices: [
          { index: 0, message: { role: "assistant", content: "reply" }, finish_reason: "stop" },
        ],
        usage: {
          prompt_tokens: 200,
          prompt_cache_hit_tokens: 200,
          completion_tokens: 5,
          total_tokens: 205,
        },
      },
    });
    const res = await p.f.chat(false);
    expect(res.status, await res.text()).toBe(200);
    const id = res.headers.get("x-request-id")!;
    const hold = await p.delivered(id);
    expect(hold.heldAtoms).toBe("320");
    const record = await p.read(id);
    expect(record.charge?.customerAtoms).toBe("320");
    const [row] =
      await db`SELECT customer_overrun_atoms::text AS excess FROM public.billing_holds WHERE request_id=${id}`;
    expect(row?.excess).toBe("85");
    expect(record.charge?.supplierCostAtoms).toBe("405");
    expect(await p.runtime.ledger.auditConservation()).toMatchObject({ ok: true });
  } finally {
    await p.close();
  }
});

test("supplier decisions cannot settle from a stale page or reuse an operation for a different invoice", async () => {
  const p = await createConversationFixture();
  try {
    const res = await p.f.chat(false);
    const request_id = res.headers.get("x-request-id")!;
    const earlier = (await p.read(request_id)).hold!.meteringSequence;
    await res.text();
    const hold = await p.delivered(request_id);
    const attempt = hold.supplierHolds[0]!;
    const input = {
      request_id,
      attempt_id: attempt.attempt_id,
      action: "SETTLE" as const,
      actor: "finance",
      evidence_ref: "invoice-41",
      reason: "confirmed upstream cost",
      supplier_cost_atoms: "18",
      operation_id: crypto.randomUUID(),
      expected_sequence: hold.meteringSequence,
    };
    const { ledger } = p.runtime;
    expect(
      await ledger.resolveSupplierAttempt({ ...input, expected_sequence: earlier }),
    ).toMatchObject({ ok: false, code: "supplier_attempt_conflict" });
    const pending = (await ledger.queryReconciliationCases({ request_id })).data[0]!;
    expect(pending.metering_sequence).toBe(hold.meteringSequence);
    expect((await p.read(request_id)).hold?.supplierHolds[0]?.state).toBe("UNKNOWN");
    expect(await ledger.resolveSupplierAttempt(input)).toMatchObject({
      ok: true,
      replayed: false,
      state: "SETTLED",
    });
    expect(await ledger.resolveSupplierAttempt(input)).toMatchObject({
      ok: true,
      replayed: true,
      state: "SETTLED",
    });
    expect(await ledger.resolveSupplierAttempt({ ...input, reason: "revised" })).toMatchObject({
      ok: false,
      code: "supplier_attempt_conflict",
    });
    const after = await p.read(request_id);
    expect(after.charge).toBeNull();
    expect(after.hold?.meteringSequence).toBeGreaterThan(hold.meteringSequence);
    expect((await ledger.getSupplierBalance(p.supplierId, "USD")).spent_atoms).toBe("18");
    expect(await ledger.auditConservation()).toMatchObject({ ok: true });
  } finally {
    await p.close();
  }
});

test("a hot wallet uses its current credit policy even when another ledger changes it during a lease", async () => {
  const p = await createConversationFixture();
  const ledger = createLedgerEngine(db, {
    leaseIdleReleaseMs: 60_000,
    leaseTtlMs: 60_000,
    batchWindowMs: 2,
  });
  try {
    const input = () => ({
      request_id: crypto.randomUUID(),
      attempt_id: crypto.randomUUID(),
      billing_account_id: p.f.billingAccountId,
      currency: "USD",
      operation: "chat" as const,
      model: p.f.model,
      idempotency_key: null,
      fingerprint: "",
      customer_atoms: "320",
      supplier_account_id: p.supplierId,
      supplier_channel_id: p.channelId,
      supplier_currency: "USD",
      supplier_atoms: "320",
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      usage_authorization: {
        hosted_tools: {},
        cache_evidence: "required" as const,
        conversation_v1: {
          transport: "json" as const,
          adapter_version_id: String(p.f.channels[0]!.adapter_version_id),
          upstream_model: "m",
        },
      },
    });
    const warm = Array.from({ length: 16 }, input);
    const acquired = await Promise.all(warm.map((item) => ledger.acquireHold(item)));
    for (const result of acquired) expect(result).toMatchObject({ ok: true });
    await Promise.all(warm.map((item) => ledger.releaseHold(item.request_id)));
    for (const [index, limit] of ["0", "1", "0"].entries()) {
      if (index > 0)
        await p.runtime.ledger.configureWalletCredit({
          billing_account_id: p.f.billingAccountId,
          currency: "USD",
          expected_version: String(index - 1),
          credit_limit_atoms: limit,
        });
      const next = input();
      const result = await ledger.acquireHold(next);
      expect(result).toMatchObject({ ok: true, replayed: false });
      if (!result.ok || result.replayed) throw new Error("Expected a new authorization");
      const hold = (await p.read(next.request_id)).hold!;
      if (index === 0) expect(hold.walletLeaseId).toBeTruthy();
      const auth = hold.supplierHolds[0]!.usage_authorization;
      expect(auth?.cache_evidence).toBe("required");
      expect(Boolean(auth?.conversation_v1)).toBe(limit === "0");
      expect(Boolean(result.conversation_settlement)).toBe(limit === "0");
      expect(await ledger.releaseHold(next.request_id)).toBe(true);
    }
    expect(await ledger.auditConservation()).toMatchObject({ ok: true });
  } finally {
    await ledger.drain();
    await p.close();
  }
});
