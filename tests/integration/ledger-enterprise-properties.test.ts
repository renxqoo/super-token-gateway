import { expect, test } from "bun:test";
import { createLedgerEngine } from "@gateway/ledger";
import { createWorkerRunner } from "@gateway/worker";
import type { SQL } from "bun";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

type Fixture = Awaited<ReturnType<typeof seedFixture>>;
type Engine = Fixture["ledger"];

async function enterprise(f: Fixture, ledger: Engine) {
  const id = crypto.randomUUID();
  const account = await f.catalog.upsertBillingAccount({
    id,
    external_ref: `console:org:${id}`,
    name: "Enterprise property",
    currency: "PTS",
    rpm: 100,
    tpm: 10000,
    concurrency: 100,
  });
  await ledger.enableEnterpriseAllocations(account.id);
  const member = async () => {
    const memberId = crypto.randomUUID();
    const userId = crypto.randomUUID();
    await ledger.applyEnterpriseMember({
      billing_account_id: id,
      member_id: memberId,
      user_id: userId,
      active: true,
    });
    return { memberId, userId };
  };
  const a = await member();
  const b = await member();
  const key = (memberId: string) =>
    f.catalog.upsertApiKey({
      billing_account_id: id,
      enterprise_member_id: memberId,
      verifier: crypto.randomUUID(),
      prefix: "sku_property",
      name: "Property key",
    });
  const credit = (atoms: number, expiresAt?: string) =>
    ledger.creditWallet({
      billing_account_id: id,
      currency: "PTS",
      external_ref: crypto.randomUUID(),
      amount_atoms: String(atoms),
      kind: expiresAt ? "GRANT" : "CASH",
      expires_at: expiresAt ?? null,
    });
  const grant = async (memberId: string, atoms: number, expiresAt: string | null = null) => {
    const operationId = crypto.randomUUID();
    await ledger.allocateEnterpriseFunds({
      billing_account_id: id,
      member_id: memberId,
      actor_id: a.userId,
      operation_id: operationId,
      reason: "Property grant",
      amount_atoms: String(atoms),
      expires_at: expiresAt,
    });
    return operationId;
  };
  const revoke = (allocationId: string, actorId = a.userId) =>
    ledger.revokeEnterpriseAllocation({
      billing_account_id: id,
      allocation_id: allocationId,
      actor_id: actorId,
      operation_id: crypto.randomUUID(),
      reason: "Property revoke",
    });
  const hold = async (keyId: string, atoms: number) => {
    const requestId = crypto.randomUUID();
    const attemptId = crypto.randomUUID();
    const result = await ledger.acquireHold({
      request_id: requestId,
      attempt_id: attemptId,
      billing_account_id: id,
      api_key_id: keyId,
      currency: "PTS",
      operation: "chat",
      model: "enterprise-property",
      idempotency_key: null,
      fingerprint: "property",
      customer_atoms: String(atoms),
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: "USD",
      supplier_atoms: "100",
      customer_price_version_id: f.flatBillingPrice.id,
      supplier_cost_version_id: f.costPrice.id,
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });
    return { requestId, attemptId, result };
  };
  return { id, a, b, key, credit, grant, revoke, hold };
}

const balance = (assignable: number, available: number, reserved: number, spent: number) => ({
  assignable_atoms: String(assignable),
  member_available_atoms: String(available),
  member_reserved_atoms: String(reserved),
  member_spent_atoms: String(spent),
});

test.each(["active", "member revoked", "allocation revoked"] as const)(
  "symptom: zero-priced cross-model fallback skips enterprise authorization (%s)",
  (state) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const e = await enterprise(f, f.ledger);
      await e.credit(50);
      const allocation = await e.grant(e.a.memberId, 30);
      const key = await e.key(e.a.memberId);
      const original = await e.hold(key.id, 20);
      expect(original.result).toMatchObject({ ok: true, held_atoms: "20" });
      if (state === "member revoked") {
        await f.ledger.applyEnterpriseMember({
          billing_account_id: e.id,
          member_id: e.a.memberId,
          user_id: e.a.userId,
          active: false,
          source_revision: 2,
        });
      } else if (state === "allocation revoked") {
        await e.revoke(allocation);
      }

      const fallback = {
        request_id: original.requestId,
        failed_attempt_id: original.attemptId,
        failed_outcome: "FAILED" as const,
        next_account_id: f.accountB.id,
        next_channel_id: f.channelB.id,
        next_currency: "USD",
        next_supplier_atoms: "73",
      };
      const switched = await f.ledger.switchSupplierAttempt({
        ...fallback,
        next_attempt_id: crypto.randomUUID(),
        next_model: "other-model",
        required_customer_atoms: "0",
      });
      if (state === "active") {
        expect(switched).toMatchObject({ ok: true, held_atoms: "0" });
      } else {
        expect(switched).toMatchObject({ ok: false, code: "member_allocation_insufficient" });
        expect((await f.ledger.getSupplierBalance(f.accountB.id, "USD")).reserved_atoms).toBe("0");
        expect(
          await f.ledger.switchSupplierAttempt({
            ...fallback,
            next_attempt_id: crypto.randomUUID(),
          }),
        ).toMatchObject({ ok: true, held_atoms: "20" });
      }
      expect(await f.ledger.releaseHold(original.requestId)).toBe(true);
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    }),
);

test.each([9, 10, 11, 17])(
  "symptom: verified UNKNOWN enterprise usage of %i can strand an authorized ten-atom hold",
  (actual) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      try {
        const e = await enterprise(f, f.ledger);
        await e.credit(30);
        await e.grant(e.a.memberId, 20);
        const key = await e.key(e.a.memberId);
        const { requestId, attemptId, result } = await e.hold(key.id, 10);
        expect(result).toMatchObject({ ok: true, held_atoms: "10" });
        const providerRequestId = "provider-" + attemptId;
        await f.ledger.markUnknown(requestId, new Map([[attemptId, providerRequestId]]));
        const receipt = {
          request_id: requestId,
          attempt_id: attemptId,
          provider_request_id: providerRequestId,
          account_id: f.accountA.id,
          channel_id: f.channelA.id,
          currency: "USD",
          evidence_ref: "metering-" + attemptId,
          actor: "reconciliation-property",
          verdict: "FINAL" as const,
          supplier_cost_atoms: "7",
          customer_usage: { input_tokens: String(actual), output_tokens: "0" },
        };
        expect(await f.ledger.submitReconciliationReceipt(receipt)).toMatchObject({
          status: "accepted",
        });
        expect(await f.ledger.processReconciliation(10)).toEqual({ receipts: 1, waivers: 0 });
        expect(await f.ledger.submitReconciliationReceipt(receipt)).toEqual({
          status: "replayed",
          state: "APPLIED",
        });
        expect(await f.ledger.processReconciliation(10)).toEqual({ receipts: 0, waivers: 0 });
        const charged = Math.min(actual, 10);
        expect(await f.ledger.getEnterpriseBalance(e.id)).toMatchObject(
          balance(10, 20 - charged, 0, charged),
        );
        const overruns = (await f.ledger.listEnterpriseSettlementOverruns(e.id, 10, 0)).items;
        expect(overruns).toEqual(
          actual <= 10
            ? []
            : [
                expect.objectContaining({
                  request_id: requestId,
                  member_id: e.a.memberId,
                  authorized_atoms: "10",
                  actual_atoms: String(actual),
                  overrun_atoms: String(actual - 10),
                }),
              ],
        );
        expect(await f.ledger.auditConservation()).toMatchObject({
          ok: true,
          open_holds: 0,
          unknown_holds: 0,
        });
      } finally {
        await f.ledger.drain();
      }
    }),
);

test.each(["permanent", "same-minute"] as const)(
  "symptom: newer %s allocations consume before an older allocation with the same expiry",
  (kind) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const e = await enterprise(f, f.ledger);
      await e.credit(40);
      const expiresAt =
        kind === "permanent"
          ? null
          : new Date((Math.floor(Date.now() / 60_000) + 5) * 60_000).toISOString();
      const old = await e.grant(e.a.memberId, 20, expiresAt);
      const next = await e.grant(e.a.memberId, 20, expiresAt);
      await db`UPDATE public.enterprise_allocations SET created_at =
      CASE WHEN id = ${old} THEN TIMESTAMPTZ '2026-01-01 00:00:00.000001Z'
        ELSE TIMESTAMPTZ '2026-01-01 00:00:00.000002Z' END
      WHERE id IN (${old}, ${next})`;
      await db`UPDATE public.wallet_lots SET id =
      CASE WHEN enterprise_allocation_id = ${old} THEN 'ffffff00-0000-4000-8000-000000000001'::uuid
        ELSE '11111100-0000-4000-8000-000000000001'::uuid END
      WHERE enterprise_allocation_id IN (${old}, ${next})`;
      const key = await e.key(e.a.memberId);
      const hold = await e.hold(key.id, 13);
      expect(hold.result.ok).toBe(true);
      const allocations = await f.ledger.getEnterpriseAllocations({
        billing_account_id: e.id,
        limit: 10,
        offset: 0,
      });
      const slices = new Map(
        allocations.items.map((item: { id: string; reserved_atoms: string }) => [
          item.id,
          item.reserved_atoms,
        ]),
      );
      expect(slices.size).toBe(2);
      expect([slices.get(old), slices.get(next)]).toEqual(["13", "0"]);
      await f.ledger.releaseHold(hold.requestId);
      await f.ledger.drain();
    }),
);

function expireAllocation(db: SQL, id: string) {
  return db`UPDATE public.enterprise_allocations SET expires_at = date_trunc('minute', statement_timestamp()) WHERE id = ${id}`;
}

test("symptom: an existing legacy Key can be reattributed to a member at cutover", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const externalId = crypto.randomUUID();
    const account = await f.catalog.upsertBillingAccount({
      external_ref: `console:org:${externalId}`,
      name: "Legacy company",
      currency: "PTS",
      rpm: 100,
      tpm: 1000,
      concurrency: 10,
    });
    const key = {
      id: crypto.randomUUID(),
      billing_account_id: account.id,
      verifier: crypto.randomUUID(),
      prefix: "sk_legacy",
      name: "Original Key",
      enabled: false,
    };
    await f.catalog.upsertApiKey(key);
    await f.ledger.enableEnterpriseAllocations(account.id);
    const member = crypto.randomUUID();
    await f.ledger.applyEnterpriseMember({
      billing_account_id: account.id,
      member_id: member,
      user_id: crypto.randomUUID(),
      active: true,
    });
    await expect(
      f.catalog.upsertApiKey({ ...key, enterprise_member_id: member }),
    ).rejects.toMatchObject({
      code: "api_key_scope_conflict",
    });
    expect(await f.catalog.upsertApiKey({ ...key, name: "Retained history" })).toMatchObject({
      id: key.id,
    });
    const replacement = {
      ...key,
      id: crypto.randomUUID(),
      verifier: crypto.randomUUID(),
      enabled: true,
      enterprise_member_id: member,
    };
    expect(await f.catalog.upsertApiKey(replacement)).toMatchObject({ id: replacement.id });
    await f.ledger.drain();
  }));

test("property: member cash routes to the same source across holds, capped settlement, refunds and closure (seed 61037)", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const ledger = createLedgerEngine(db, { enableLeases: true, batchWindowMs: 1 });
    let random = 61_037;
    const sample = (size: number) => {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      return random % size;
    };
    try {
      for (let round = 0; round < 16; round++) {
        const e = await enterprise(f, ledger);
        const initial = [12 + sample(23), 15 + sample(27)];
        for (const value of initial) await e.credit(value);
        const starting = await ledger.getWalletWithLots(e.id, "PTS");
        const total = initial[0]! + initial[1]!;
        const b = 1 + sample(4);
        const a = total - b - (1 + sample(5));
        const grantA = await e.grant(e.a.memberId, a);
        const grantB = await e.grant(e.b.memberId, b);
        const [keyA, keyA2, keyB] = await Promise.all([
          e.key(e.a.memberId),
          e.key(e.a.memberId),
          e.key(e.b.memberId),
        ]);
        const read = () => ledger.getEnterpriseBalance(e.id);
        expect(await read()).toMatchObject(balance(total - a - b, a + b, 0, 0));
        const prepared = await Promise.all([e.hold(keyA.id, a), e.hold(keyA2.id, a)]);
        const accepted = prepared.find(({ result }) => result.ok)!;
        expect(prepared.filter(({ result }) => result.ok)).toHaveLength(1);
        expect((await e.hold(keyB.id, b + 1)).result).toMatchObject({
          ok: false,
          code: "member_allocation_insufficient",
        });
        expect(await read()).toMatchObject(balance(total - a - b, b, a, 0));
        const close = async () => {
          if (round % 3 === 0) await expireAllocation(db, grantA);
          else if (round % 3 === 1) await e.revoke(grantA);
          else
            await ledger.applyEnterpriseMember({
              billing_account_id: e.id,
              member_id: e.a.memberId,
              user_id: e.a.userId,
              active: false,
              source_revision: 2,
            });
        };
        const closedBefore = round % 2 === 0;
        if (closedBefore) await close();
        const actual = round % 4 < 2 ? a + 2 + sample(5) : a - (1 + sample(5));
        const charged = Math.min(a, actual);
        const input = {
          request_id: accepted.requestId,
          selected_attempt_id: accepted.attemptId,
          channel_id: f.channelA.id,
          billing_price_id: f.flatBillingPrice.id,
          cost_version_id: f.costPrice.id,
          usage: { input_tokens: String(actual), output_tokens: "0" },
          billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
          billing_basis: "PROVIDER_USAGE" as const,
          supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
          supplier_currency: "USD",
        };
        const settled = await ledger.commitTerminal(input);
        expect(settled).toMatchObject({
          ok: true,
          customer_atoms: String(charged),
          debt_atoms: "0",
        });
        if (!settled.ok) throw new Error(settled.message);
        expect(await ledger.commitTerminal(input)).toMatchObject({
          charge_id: settled.charge_id,
          replayed: true,
        });
        const unused = a - charged;
        expect(await read()).toMatchObject(
          balance(
            total - a - b + (closedBefore ? unused : 0),
            b + (closedBefore ? 0 : unused),
            0,
            charged,
          ),
        );
        const part = 1 + sample(charged - 1);
        const refund = async (amount: number) => {
          const request = {
            charge_id: settled.charge_id,
            external_ref: crypto.randomUUID(),
            amount_atoms: String(amount),
            reason: "Property refund",
          };
          const receipt = await ledger.refundCharge(request);
          expect(receipt.refunded_atoms).toBe(String(amount));
          expect(await ledger.refundCharge(request)).toMatchObject({
            operation_id: receipt.operation_id,
            replayed: true,
          });
        };
        await refund(part);
        expect(await read()).toMatchObject(
          balance(
            total - a - b + (closedBefore ? unused + part : 0),
            b + (closedBefore ? 0 : unused + part),
            0,
            charged - part,
          ),
        );
        if (!closedBefore) await close();
        await refund(charged - part);
        expect(await read()).toMatchObject(balance(total - b, b, 0, 0));
        await e.revoke(grantB, e.b.userId);
        const restored = await ledger.getWalletWithLots(e.id, "PTS");
        expect(
          restored?.lots.filter((lot) => starting?.lots.some((original) => original.id === lot.id)),
        ).toEqual(starting?.lots);
        expect(await read()).toMatchObject(balance(total, 0, 0, 0));
      }
      expect(await ledger.auditConservation()).toMatchObject({
        ok: true,
        open_holds: 0,
        unknown_holds: 0,
      });
    } finally {
      await ledger.drain();
      await f.ledger.drain();
    }
  }));

test.each(["debit", "scheduled-worker"] as const)(
  "symptom: unswept expired enterprise cash cannot be accessed by %s",
  (path) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const e = await enterprise(f, f.ledger);
      const funded = await e.credit(37);
      const grant = await e.grant(e.a.memberId, 37);
      await expireAllocation(db, grant);
      expect(await f.ledger.getEnterpriseBalance(e.id)).toMatchObject(balance(37, 0, 0, 0));
      if (path === "debit") {
        const request = {
          billing_account_id: e.id,
          currency: "PTS",
          external_ref: "expired-debit",
          delta_atoms: "-37",
          reason: "Expire then debit",
        };
        const adjustment = await f.ledger.adjustWallet(request);
        expect(adjustment).toMatchObject({ funded_atoms: "37", available_atoms: "0" });
        expect(await f.ledger.adjustWallet(request)).toMatchObject({
          funded_atoms: "37",
          replayed: true,
        });
      } else {
        const worker = createWorkerRunner({ db, maintenanceIntervalMs: 20 });
        const restored = async () => {
          const wallet = await f.ledger.getWalletWithLots(e.id, "PTS");
          return wallet?.lots.find((lot) => lot.id === funded.lot_id)?.available_atoms;
        };
        await worker.start();
        try {
          const end = performance.now() + 3000;
          while ((await restored()) !== "37" && performance.now() < end) await Bun.sleep(10);
          expect(await restored()).toBe("37");
        } finally {
          await worker.stop();
        }
        expect(await f.ledger.sweepClosedEnterpriseAllocations()).toBe(0);
      }
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
      await f.ledger.drain();
    }),
);

test.each([2, 3, 4])(
  "property: symptom enterprise allocation split across %i permanent POINTS CASH source lots consumed out of FIFO order",
  (lotCount) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const ledger = createLedgerEngine(db, { enableLeases: false, batchWindowMs: 1 });
      try {
        for (let trial = 0; trial < 8; trial++) {
          const e = await enterprise(f, ledger);
          const sourceLotIds: string[] = [];
          const perLot = 10;
          const base = Date.UTC(2026, 5, 1, 0, trial, 0);
          for (let i = 0; i < lotCount; i++) {
            const credit = await e.credit(perLot);
            sourceLotIds.push(credit.lot_id);
            await db`
              UPDATE public.wallet_lots
              SET created_at = ${new Date(base + i * 1000).toISOString()}::timestamptz
              WHERE id = ${credit.lot_id}
            `;
          }
          await e.grant(e.a.memberId, lotCount * perLot);
          const key = await e.key(e.a.memberId);
          for (let step = 0; step < lotCount; step++) {
            const h1 = await e.hold(key.id, perLot);
            expect(h1.result.ok).toBe(true);
            const settled = await ledger.commitTerminal({
              request_id: h1.requestId,
              selected_attempt_id: h1.attemptId,
              channel_id: f.channelA.id,
              billing_price_id: f.flatBillingPrice.id,
              cost_version_id: f.costPrice.id,
              usage: { input_tokens: String(perLot), output_tokens: "0" },
              billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
              billing_basis: "PROVIDER_USAGE",
              supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
              supplier_currency: "USD",
            });
            expect(settled.ok).toBe(true);
            const subLots = await db<{ enterprise_source_lot_id: string; spent_atoms: string }[]>`
              SELECT enterprise_source_lot_id::text AS enterprise_source_lot_id, spent_atoms::text AS spent_atoms
              FROM public.wallet_lots
              WHERE enterprise_source_lot_id = ANY(${sourceLotIds}::uuid[])
            `;
            const bySource = new Map(
              subLots.map((row) => [row.enterprise_source_lot_id, row.spent_atoms]),
            );
            for (let j = 0; j < lotCount; j++) {
              expect(bySource.get(sourceLotIds[j]!), `trial ${trial} step ${step} lot ${j}`).toBe(
                j <= step ? String(perLot) : "0",
              );
            }
          }
        }
        expect(await ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
      } finally {
        await ledger.drain();
        await f.ledger.drain();
      }
    }),
);

test("symptom: supplier model switch left closed enterprise allocation sub-lots unreturned after restoring customer hold", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const ledger = createLedgerEngine(db, { enableLeases: false, batchWindowMs: 1 });
    try {
      const e = await enterprise(f, ledger);
      const source = await e.credit(50);
      const grantA = await e.grant(e.a.memberId, 20);
      const grantB = await e.grant(e.a.memberId, 25);
      const key = await e.key(e.a.memberId);

      const h1 = await e.hold(key.id, 15);
      expect(h1.result.ok).toBe(true);
      await e.revoke(grantA);

      const nextAttemptId = crypto.randomUUID();
      const switched = await ledger.switchSupplierAttempt({
        request_id: h1.requestId,
        failed_attempt_id: h1.attemptId,
        failed_outcome: "FAILED",
        next_attempt_id: nextAttemptId,
        next_model: "fallback-model",
        next_account_id: f.accountA.id,
        next_channel_id: f.channelA.id,
        next_currency: "USD",
        next_supplier_atoms: "100",
        required_customer_atoms: "18",
      });
      expect(switched.ok).toBe(true);

      const closedSubLots = await db<{ available_atoms: string; reserved_atoms: string }[]>`
        SELECT available_atoms::text AS available_atoms, reserved_atoms::text AS reserved_atoms
        FROM public.wallet_lots
        WHERE enterprise_allocation_id = ${grantA}
      `;
      expect(closedSubLots.length).toBeGreaterThan(0);
      for (const row of closedSubLots) {
        expect(row.available_atoms).toBe("0");
        expect(row.reserved_atoms).toBe("0");
      }

      const [parentLot] = await db<{ available_atoms: string }[]>`
        SELECT available_atoms::text AS available_atoms
        FROM public.wallet_lots
        WHERE id = ${source.lot_id}
      `;
      expect(parentLot?.available_atoms).toBe("25");
      expect(await ledger.getEnterpriseBalance(e.id)).toMatchObject(balance(25, 7, 18, 0));

      const settled = await ledger.commitTerminal({
        request_id: h1.requestId,
        selected_attempt_id: nextAttemptId,
        channel_id: f.channelA.id,
        billing_price_id: f.flatBillingPrice.id,
        cost_version_id: f.costPrice.id,
        usage: { input_tokens: "18", output_tokens: "0" },
        billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
        billing_basis: "PROVIDER_USAGE",
        supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
        supplier_currency: "USD",
      });
      expect(settled).toMatchObject({ ok: true, customer_atoms: "18" });
      expect(await ledger.getEnterpriseBalance(e.id)).toMatchObject(balance(25, 7, 0, 18));
      const allocs = await ledger.getEnterpriseAllocations({
        billing_account_id: e.id,
        limit: 10,
        offset: 0,
      });
      const byId = new Map(allocs.items.map((item) => [item.id, item]));
      expect(byId.get(grantA)).toMatchObject({ status: "REVOKED", available_atoms: "0" });
      expect(byId.get(grantB)).toMatchObject({
        status: "ACTIVE",
        available_atoms: "7",
        spent_atoms: "18",
      });
      expect(await ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    } finally {
      await ledger.drain();
      await f.ledger.drain();
    }
  }));

test("property: getEnterpriseBalance, getEnterpriseMemberQuotas, and getEnterpriseAllocations agree across grant, hold, settle, revoke, and expiry", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const ledger = createLedgerEngine(db, { enableLeases: false, batchWindowMs: 1 });
    let rng = 90913;
    const sample = (max: number) => {
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
      return rng % max;
    };
    const assertConsistent = async (
      e: Awaited<ReturnType<typeof enterprise>>,
      totalPool: number,
    ) => {
      const bal = await ledger.getEnterpriseBalance(e.id);
      const quotas = await ledger.getEnterpriseMemberQuotas(e.id, [e.a.memberId, e.b.memberId]);
      const allAllocs = await ledger.getEnterpriseAllocations({
        billing_account_id: e.id,
        limit: 100,
        offset: 0,
      });
      expect(quotas.currency).toBe(bal.currency);
      expect(allAllocs.currency).toBe(bal.currency);
      const sumQAvail = quotas.items.reduce((acc, q) => acc + BigInt(q.available_atoms), 0n);
      const sumQSpent = quotas.items.reduce((acc, q) => acc + BigInt(q.spent_atoms), 0n);
      const sumAllocAvail = allAllocs.items.reduce((acc, a) => acc + BigInt(a.available_atoms), 0n);
      const sumAllocReserved = allAllocs.items.reduce(
        (acc, a) => acc + BigInt(a.reserved_atoms),
        0n,
      );
      const sumAllocSpent = allAllocs.items.reduce((acc, a) => acc + BigInt(a.spent_atoms), 0n);
      expect(sumQAvail.toString()).toBe(bal.member_available_atoms);
      expect(sumQSpent.toString()).toBe(bal.member_spent_atoms);
      expect(sumAllocAvail.toString()).toBe(bal.member_available_atoms);
      expect(sumAllocReserved.toString()).toBe(bal.member_reserved_atoms);
      expect(sumAllocSpent.toString()).toBe(bal.member_spent_atoms);
      expect(
        BigInt(bal.assignable_atoms) +
          BigInt(bal.member_available_atoms) +
          BigInt(bal.member_reserved_atoms) +
          BigInt(bal.member_spent_atoms),
      ).toBe(BigInt(totalPool));
      for (const m of [e.a.memberId, e.b.memberId]) {
        const q = quotas.items.find((row) => row.member_id === m)!;
        const memberAllocs = await ledger.getEnterpriseAllocations({
          billing_account_id: e.id,
          member_id: m,
          limit: 100,
          offset: 0,
        });
        expect(memberAllocs.total_granted_atoms).toBe(q.total_granted_atoms);
        expect(
          memberAllocs.items.reduce((acc, a) => acc + BigInt(a.available_atoms), 0n).toString(),
        ).toBe(q.available_atoms);
        expect(
          memberAllocs.items.reduce((acc, a) => acc + BigInt(a.spent_atoms), 0n).toString(),
        ).toBe(q.spent_atoms);
      }
    };
    try {
      for (let round = 0; round < 10; round++) {
        const e = await enterprise(f, ledger);
        const totalPool = 100 + sample(50);
        await e.credit(totalPool);
        const gA1 = await e.grant(e.a.memberId, 20 + sample(15));
        const gA2 = await e.grant(e.a.memberId, 10 + sample(10));
        const gB1 = await e.grant(e.b.memberId, 15 + sample(15));
        const keyA = await e.key(e.a.memberId);
        const keyB = await e.key(e.b.memberId);
        await assertConsistent(e, totalPool);

        const hA = await e.hold(keyA.id, 12);
        expect(hA.result.ok).toBe(true);
        await assertConsistent(e, totalPool);

        if (round % 2 === 0) await e.revoke(gA2);
        else await expireAllocation(db, gA2);
        await assertConsistent(e, totalPool);

        const settledA = await ledger.commitTerminal({
          request_id: hA.requestId,
          selected_attempt_id: hA.attemptId,
          channel_id: f.channelA.id,
          billing_price_id: f.flatBillingPrice.id,
          cost_version_id: f.costPrice.id,
          usage: { input_tokens: String(5 + sample(7)), output_tokens: "0" },
          billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
          billing_basis: "PROVIDER_USAGE",
          supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
          supplier_currency: "USD",
        });
        expect(settledA.ok).toBe(true);
        await assertConsistent(e, totalPool);

        const hB = await e.hold(keyB.id, 8);
        expect(hB.result.ok).toBe(true);
        await assertConsistent(e, totalPool);
        await ledger.releaseHold(hB.requestId);
        await e.revoke(gA1);
        await e.revoke(gB1);
        await assertConsistent(e, totalPool);
      }
      expect(await ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    } finally {
      await ledger.drain();
      await f.ledger.drain();
    }
  }));
