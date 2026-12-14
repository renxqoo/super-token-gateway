import { expect, test, spyOn } from "bun:test";
import { createConversationFixture } from "./conversation-settlement-fixture.ts";
import { db, fakeUpstream, registerRoutingFixture } from "./smart-routing-fixture.ts";

registerRoutingFixture();

test.each([0, 1, 5])(
  "symptom: a receipt can rewrite or omit %i reasoning tokens already delivered",
  async (reasoning) => {
    const p = await createConversationFixture();
    try {
      const { ledger } = p.runtime;
      p.upstream.set({
        unaryBody: {
          choices: [
            { index: 0, message: { role: "assistant", content: "reply" }, finish_reason: "stop" },
          ],
          usage: {
            prompt_tokens: 10,
            completion_tokens: 5,
            total_tokens: 15,
            completion_tokens_details: { reasoning_tokens: reasoning },
          },
        },
      });
      for (const reported of [reasoning, undefined, (reasoning + 1) % 6]) {
        const res = await p.f.chat(false);
        expect(res.status, await res.text()).toBe(200);
        const request_id = res.headers.get("x-request-id")!;
        const hold = await p.delivered(request_id);
        const attempt = hold.supplierHolds[0]!;
        const usage = {
          input_tokens: "4",
          cached_input_tokens: "6",
          output_tokens: "5",
          ...(reported !== undefined && { reasoning_tokens: String(reported) }),
        };
        const decision = {
          request_id,
          actor: "finance",
          operation_id: crypto.randomUUID(),
          expected_sequence: hold.meteringSequence,
          evidence_ref: request_id,
          reason: "verified usage",
          action: "SETTLE" as const,
          billing_price_id: attempt.customer_price_version_id!,
          supplier_cost_atoms: "9",
          usage,
        };
        if (reported !== reasoning)
          await expect(ledger.resolveRequest(decision)).rejects.toMatchObject({
            code: "reconcile_required_conflict",
          });
        expect(
          await ledger.submitReconciliationReceipt({
            request_id,
            attempt_id: attempt.attempt_id,
            channel_id: p.channelId,
            account_id: p.supplierId,
            currency: "USD",
            provider_request_id: attempt.provider_request_id ?? request_id,
            match_reason: "verified",
            actor: "supplier",
            evidence_ref: request_id,
            verdict: "FINAL",
            supplier_cost_atoms: "9",
            customer_usage: usage,
          }),
        ).toMatchObject({ status: "accepted" });
        await ledger.processReconciliation(5);
        const record = await p.read(request_id);
        if (reported === reasoning) {
          expect(record.charge).toMatchObject({ customerAtoms: "21" });
          const generation = await p.runtime.fetchPublic(
            new Request("http://gateway.local/v1/generation?id=" + request_id, {
              headers: { authorization: "Bearer " + p.f.key },
            }),
          );
          expect(await generation.json()).toMatchObject({
            data: { tokens_prompt: 10, tokens_cached: 6, tokens_completion: 5 },
          });
        } else {
          expect(record.charge).toBeNull();
          expect(record.hold?.state).toBe("UNKNOWN");
          expect(
            (await ledger.queryReconciliationCases({ request_id, filter: "review" })).data[0]
              ?.receipts[0]?.state,
          ).toBe("REVIEW");
        }
      }
      expect(await ledger.auditConservation()).toMatchObject({ ok: true });
    } finally {
      await p.close();
    }
  },
);

test("symptom: a locked earliest deadline starves the next customer at batch size one", async () => {
  const p = await createConversationFixture();
  try {
    const ids: string[] = [];
    for (const age of [2, 1]) {
      const res = await p.f.chat(false);
      expect(res.status, await res.text()).toBe(200);
      const id = res.headers.get("x-request-id")!;
      await p.delivered(id);
      await db`UPDATE public.billing_holds SET customer_deadline_at=clock_timestamp()-${age}*interval '1 second' WHERE request_id=${id}`;
      ids.push(id);
    }
    const { ledger } = p.runtime;
    await db.begin(async (tx) => {
      await tx`SELECT request_id FROM public.billing_holds WHERE request_id=${ids[0]!} FOR NO KEY UPDATE`;
      await ledger.processReconciliation(1);
      await ledger.processReconciliation(1);
      expect((await p.read(ids[0]!)).hold?.state).toBe("UNKNOWN");
      expect((await p.read(ids[1]!)).hold?.state).toBe("RELEASED");
    });
    await ledger.processReconciliation(1);
    expect((await p.read(ids[0]!)).hold?.state).toBe("RELEASED");
    expect(await ledger.auditConservation()).toMatchObject({ ok: true });
  } finally {
    await p.close();
  }
});

test.each(["manual", "receipt", "audit"])(
  "symptom: a prior ambiguous supplier substitutes for the delivered attempt during %s",
  async (mode) => {
    const fallback = fakeUpstream("backup");
    const p = await createConversationFixture({
      fallback,
      retryOnAmbiguous: true,
      adapterOverrides: (index) => (index === 0 ? { reconciliation_evidence_required: true } : {}),
    });
    try {
      p.upstream.set({ status: 503, unaryBody: { error: { code: "unknown_execution" } } });
      const res = await p.f.chat(false, undefined, { key: "ambiguous-delivery" });
      expect(res.status, await res.text()).toBe(200);
      const request_id = res.headers.get("x-request-id")!;
      const hold = await p.delivered(request_id);
      expect(hold.supplierHolds.map((a) => a.state)).toEqual(["UNKNOWN", "UNKNOWN"]);
      const first = hold.supplierHolds[0]!;
      const last = hold.supplierHolds[1]!;
      expect(hold.deliveryWrite?.attempt_id).toBe(last.attempt_id);
      const { ledger } = p.runtime;
      const common = {
        request_id,
        actor: "finance",
        reason: "supplier confirmed no cost",
        operation_id: crypto.randomUUID(),
        evidence_ref: request_id,
        expected_sequence: hold.meteringSequence,
      };
      expect(
        await ledger.resolveSupplierAttempt({
          ...common,
          action: "RELEASE",
          attempt_id: (mode === "audit" ? first : last).attempt_id,
        }),
      ).toMatchObject({ ok: true, state: "RELEASED" });
      const after = (await p.read(request_id)).hold!;
      if (mode === "manual") {
        await expect(
          ledger.resolveRequest({
            ...common,
            action: "SETTLE",
            expected_sequence: after.meteringSequence,
            operation_id: crypto.randomUUID(),
            billing_price_id: first.customer_price_version_id!,
            supplier_cost_atoms: "9",
            usage: { input_tokens: "4", cached_input_tokens: "6", output_tokens: "5" },
          }),
        ).rejects.toMatchObject({ code: "reconcile_required_conflict" });
      } else if (mode === "receipt") {
        expect(
          await ledger.submitReconciliationReceipt({
            request_id,
            attempt_id: first.attempt_id,
            channel_id: p.channelId,
            account_id: p.supplierId,
            currency: "USD",
            provider_request_id: first.provider_request_id ?? "external",
            match_reason: "verified",
            actor: "supplier",
            evidence_ref: request_id,
            verdict: "NOT_EXECUTED",
          }),
        ).toMatchObject({ status: "accepted" });
        await ledger.processReconciliation(8);
        expect((await p.read(request_id)).hold?.supplierHolds.map((a) => a.state)).toEqual([
          "RELEASED",
          "RELEASED",
        ]);
      } else {
        const [entry] =
          await db`SELECT attempt_id,decision->>'supplier_state' AS state FROM public.billing_metering_decisions WHERE request_id=${request_id} AND sequence=${after.meteringSequence}`;
        expect(entry).toMatchObject({ attempt_id: first.attempt_id, state: "RELEASED" });
      }
      const bill = await p.read(request_id);
      expect(bill.hold?.state).toBe("UNKNOWN");
      expect(bill.charge).toBeNull();
      expect(await ledger.auditConservation()).toMatchObject({ ok: true });
    } finally {
      await p.close();
      await fallback.server.stop(true);
    }
  },
);

test.each(["invalid_end", "tool_calls", "content_filter"])(
  "symptom: unsupported finish %s allows a pending text delivery",
  async (reason) => {
    const p = await createConversationFixture();
    try {
      const frame = {
        choices: [
          { index: 0, delta: { role: "assistant", content: "partial" }, finish_reason: reason },
        ],
      };
      p.upstream.set({ streamFrames: "data: " + JSON.stringify(frame) + "\n\ndata: [DONE]\n\n" });
      const res = await p.f.chat(true);
      const wire = await res.text();
      expect(wire).not.toContain("[DONE]");
      expect(wire).toContain("invalid_upstream_usage");
      const record = await p.read(res.headers.get("x-request-id")!);
      expect(record.hold?.deliveryWrite).toBeNull();
      expect(record.charge).toBeNull();
    } finally {
      await p.close();
    }
  },
);

test("symptom: downstream cancellation while registering delivery leaves a known failure pending", async () => {
  const p = await createConversationFixture();
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const { ledger } = p.runtime;
  const original = ledger.pendingDeliverySequence.bind(ledger);
  const wait = spyOn(ledger, "pendingDeliverySequence").mockImplementation(async (...args) => {
    entered.resolve();
    await gate.promise;
    return original(...args);
  });
  try {
    const abort = new AbortController();
    const res = await p.f.chat(true, abort.signal);
    const body = res.text().catch((error) => {
      if (!abort.signal.aborted) throw error;
    });
    await Promise.race([
      entered.promise,
      body.then(() => {
        throw new Error("stream closed before delivery registration");
      }),
    ]);
    abort.abort();
    gate.resolve();
    await body;
    const hold = await p.delivered(res.headers.get("x-request-id")!);
    expect(hold.deliveryWrite?.write_result).toBe("failed");
    expect(hold.deliveryReview?.reason).toBe("UNCONFIRMED");
  } finally {
    gate.resolve();
    wait.mockRestore();
    await p.close();
  }
});
