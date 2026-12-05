import { expect, test } from "bun:test";
import type { SQL } from "bun";
import { createLedgerEngine } from "@gateway/ledger";
import {
  acquireChatHold,
  makeChatCommit,
  seedFixture,
  warmChatLeases,
  withLedgerDb,
} from "./ledger-fixture.ts";

type Ledger = ReturnType<typeof createLedgerEngine>;
type Fixture = Awaited<ReturnType<typeof seedFixture>>;

function withUnleasedSupplierHold(
  supplierAtoms: string,
  verify: (fixture: {
    db: SQL;
    ledger: Ledger;
    account: Fixture["accountA"];
    fixture: Fixture;
    requestId: string;
    attemptId: string;
    cell: number;
  }) => Promise<void>,
) {
  return withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const ledger = createLedgerEngine(db, { enableLeases: false });
    try {
      await ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "conservation-open-hold-cash",
        amount_atoms: "100",
        kind: "CASH",
      });
      const {
        res: hold,
        requestId,
        attemptId,
      } = await acquireChatHold(
        ledger,
        f,
        f.billingAccount.id,
        new Date(Date.now() + 60_000).toISOString(),
        { customer_atoms: "15", supplier_atoms: supplierAtoms },
      );
      if (!hold.ok) throw new Error(`Expected a funded hold: ${hold.code}`);
      if (hold.replayed) throw new Error("Expected a newly funded hold");
      await verify({
        db,
        ledger,
        account: f.accountA,
        fixture: f,
        requestId,
        attemptId,
        cell: hold.supplier_cell,
      });
    } finally {
      await ledger.drain();
    }
  });
}

test.each(["wallet", "supplier"] as const)(
  "symptom: an overcommitted %s lease passes conservation or prevents safe expiry cleanup",
  (side) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const ledger = createLedgerEngine(db, { leaseIdleReleaseMs: 60_000, leaseTtlMs: 60_000 });
      const expiry = new Date(Date.now() + 60_000).toISOString();
      try {
        await ledger.creditWallet({
          billing_account_id: f.billingAccount.id,
          currency: "PTS",
          external_ref: "lease-claim-budget-test",
          amount_atoms: "100000000",
          kind: "CASH",
        });
        await ledger.rechargeSupplier({
          account_id: f.accountA.id,
          currency: "USD",
          external_ref: "supplier-claim-budget-test",
          amount_atoms: "500000000",
        });
        await warmChatLeases(ledger, f, f.billingAccount.id, expiry);
        const [booked, first, second] = await Promise.all([
          acquireChatHold(ledger, f, f.billingAccount.id, expiry),
          acquireChatHold(ledger, f, f.billingAccount.id, expiry),
          acquireChatHold(ledger, f, f.billingAccount.id, expiry),
        ]);
        expect([booked, first, second].every(({ res }) => res.ok)).toBe(true);
        expect(
          await ledger.commitTerminal(
            makeChatCommit(f, booked.requestId, booked.attemptId, f.billingAccount.id),
          ),
        ).toMatchObject({ ok: true, customer_atoms: "100", supplier_cost_atoms: "50" });

        type LeaseBudget = { lease_id: string; remaining_atoms: string; spent_atoms: string };
        const budgets =
          side === "wallet"
            ? await db<LeaseBudget[]>`
              SELECT l.id::text AS lease_id, l.remaining_atoms::text, l.spent_atoms::text
              FROM public.billing_holds h JOIN public.wallet_leases l ON l.id = h.wallet_lease_id
              WHERE h.request_id IN (${first.requestId}::uuid, ${second.requestId}::uuid) AND l.state = 'ACTIVE'
            `
            : await db<LeaseBudget[]>`
              SELECT l.id::text AS lease_id, l.remaining_atoms::text, l.spent_atoms::text
              FROM public.billing_holds h JOIN public.supplier_leases l ON l.id = h.supplier_lease_id
              WHERE h.request_id IN (${first.requestId}::uuid, ${second.requestId}::uuid) AND l.state = 'ACTIVE'
            `;
        expect(budgets).toHaveLength(2);
        const [budget, sameLease] = budgets;
        expect(budget?.lease_id).toBe(sameLease?.lease_id);
        expect(budget?.spent_atoms).toBe(side === "wallet" ? "100" : "50");
        if (!budget) throw new Error("Expected two open requests on the active lease");
        const firstClaim = side === "wallet" ? 200n : 100n;
        const setSecondClaim = (amount: bigint) =>
          side === "wallet"
            ? db`
              UPDATE public.billing_holds SET held_atoms = ${String(amount)}::numeric
              WHERE request_id = ${second.requestId}::uuid
            `
            : db`
              UPDATE public.billing_holds
              SET supplier_holds = jsonb_set(supplier_holds, '{0,held_atoms}', to_jsonb(${String(amount)}::text))
              WHERE request_id = ${second.requestId}::uuid
            `;
        const exactSecondClaim = BigInt(budget.remaining_atoms) - firstClaim;
        expect(exactSecondClaim).toBeGreaterThan(1n);
        try {
          for (const adjustment of [-1n, 0n, 1n]) {
            await setSecondClaim(exactSecondClaim + adjustment);
            expect(await ledger.auditConservation()).toMatchObject({
              ok: adjustment <= 0n,
              reservation_mismatches: adjustment > 0n ? 1 : 0,
              wallet_mismatches: 0,
              supplier_ledger_mismatches: 0,
              open_holds: 2,
            });
          }
          await setSecondClaim(BigInt(budget.remaining_atoms) + 1n);
          await db`UPDATE public.billing_holds SET expires_at = now() WHERE request_id = ${second.requestId}::uuid`;
          expect(await ledger.sweepTimedOutHolds(1)).toBe(0);
          expect(await ledger.auditConservation()).toMatchObject({
            ok: false,
            reservation_mismatches: 1,
            wallet_mismatches: 0,
            open_holds: 2,
            unknown_holds: 0,
          });
          await setSecondClaim(exactSecondClaim + 1n);
          const idleLeaseId = "ffffffff-ffff-ffff-ffff-ffffffffffff";
          await db.begin(async (tx) => {
            if (side === "wallet") {
              await tx`
                UPDATE public.wallet_leases SET expires_at = now() - interval '2 seconds'
                WHERE id = ${budget.lease_id}::uuid
              `;
              await tx`
                INSERT INTO public.wallet_leases (id, node_id, wallet_id, currency, expires_at, remaining_atoms)
                SELECT ${idleLeaseId}::uuid, 'idle-audit-fixture', wallet_id, currency, now() - interval '1 second', 0
                FROM public.wallet_leases WHERE id = ${budget.lease_id}::uuid
              `;
            } else {
              await tx`
                UPDATE public.supplier_leases SET expires_at = now() - interval '2 seconds'
                WHERE id = ${budget.lease_id}::uuid
              `;
              await tx`
                INSERT INTO public.supplier_leases (id, node_id, account_id, currency, cell, expires_at, remaining_atoms)
                SELECT ${idleLeaseId}::uuid, 'idle-audit-fixture', account_id, currency, cell, expires_at, 0
                FROM public.supplier_leases WHERE id = ${budget.lease_id}::uuid
              `;
            }
          });
          expect(await ledger.sweepExpiredLeases(1)).toBe(0);
          expect(await ledger.sweepExpiredLeases(1)).toBe(1);
          const [idleLease] =
            side === "wallet"
              ? await db`SELECT state FROM public.wallet_leases WHERE id = ${idleLeaseId}::uuid`
              : await db`SELECT state FROM public.supplier_leases WHERE id = ${idleLeaseId}::uuid`;
          expect(idleLease?.state).toBe("CLOSED");
          const attachments = await db<{ wallet_lease_id: string; supplier_lease_id: string }[]>`
            SELECT wallet_lease_id::text, supplier_lease_id::text FROM public.billing_holds
            WHERE request_id IN (${first.requestId}::uuid, ${second.requestId}::uuid)
          `;
          expect(
            attachments.map((row) =>
              side === "wallet" ? row.wallet_lease_id : row.supplier_lease_id,
            ),
          ).toEqual([budget.lease_id, budget.lease_id]);
        } finally {
          await setSecondClaim(firstClaim);
          await db`UPDATE public.billing_holds SET expires_at = ${expiry}::timestamptz WHERE request_id = ${second.requestId}::uuid`;
        }
        expect(await ledger.sweepExpiredLeases()).toBe(1);
        expect(await ledger.auditConservation()).toMatchObject({
          ok: true,
          reservation_mismatches: 0,
        });
      } finally {
        await ledger.drain();
      }
    }),
);

test.each([
  { mode: "leased-held-empty", leased: true, holdState: "HELD" as const, attempts: "[]" },
  { mode: "leased-held-released", leased: true, holdState: "HELD" as const, attempts: "RELEASED" },
  { mode: "leased-held-settled", leased: true, holdState: "HELD" as const, attempts: "SETTLED" },
  {
    mode: "leased-held-unknown-only",
    leased: true,
    holdState: "HELD" as const,
    attempts: "UNKNOWN",
  },
  { mode: "leased-unknown-empty", leased: true, holdState: "UNKNOWN" as const, attempts: "[]" },
  {
    mode: "leased-unknown-released",
    leased: true,
    holdState: "UNKNOWN" as const,
    attempts: "RELEASED",
  },
  {
    mode: "leased-unknown-settled",
    leased: true,
    holdState: "UNKNOWN" as const,
    attempts: "SETTLED",
  },
  { mode: "unleased-held-empty", leased: false, holdState: "HELD" as const, attempts: "[]" },
  {
    mode: "unleased-held-released",
    leased: false,
    holdState: "HELD" as const,
    attempts: "RELEASED",
  },
  { mode: "unleased-held-settled", leased: false, holdState: "HELD" as const, attempts: "SETTLED" },
  {
    mode: "unleased-held-unknown-only",
    leased: false,
    holdState: "HELD" as const,
    attempts: "UNKNOWN",
  },
  { mode: "unleased-unknown-empty", leased: false, holdState: "UNKNOWN" as const, attempts: "[]" },
] as const)(
  "symptom: an open $mode hold without a valid supplier attempt passes conservation or releases its lease reserve",
  ({ leased, holdState, attempts }) =>
    withUnleasedSupplierHold(
      "19",
      async ({ db, ledger, account, fixture, requestId, attemptId, cell }) => {
        if (holdState === "UNKNOWN") expect(await ledger.markUnknown(requestId)).toBe(true);
        const [original] = await db<{ supplier_holds: string }[]>`
        SELECT supplier_holds::text FROM public.billing_holds WHERE request_id = ${requestId}::uuid`;
        if (!original) throw new Error("Expected the original supplier hold");

        const leaseId = leased ? crypto.randomUUID() : null;
        const healthyIdleLease = leased ? crypto.randomUUID() : null;
        const keepCellReserve = leased || attempts === "UNKNOWN";
        await db.begin(async (tx) => {
          if (leaseId && healthyIdleLease) {
            await tx`INSERT INTO public.supplier_leases (id, node_id, account_id, currency, cell, expires_at, remaining_atoms)
            VALUES (${leaseId}::uuid, 'missing-attempt-fixture', ${account.id}::uuid, 'USD', ${cell}, now() - interval '2 minutes', 19),
              (${healthyIdleLease}::uuid, 'healthy-idle-fixture', ${account.id}::uuid, 'USD', ${cell}, now() - interval '1 minute', 0)`;
            await tx`UPDATE public.billing_holds SET supplier_lease_id = ${leaseId}::uuid
            WHERE request_id = ${requestId}::uuid`;
          } else if (!keepCellReserve) {
            await tx`UPDATE public.supplier_cells SET reserved_atoms = 0
            WHERE account_id = ${account.id}::uuid AND currency = 'USD' AND cell = ${cell}`;
          }
          if (attempts === "[]") {
            await tx`UPDATE public.billing_holds SET supplier_holds = '[]'::jsonb
            WHERE request_id = ${requestId}::uuid`;
          } else {
            await tx`UPDATE public.billing_holds
            SET supplier_holds = jsonb_set(supplier_holds, '{0,state}', to_jsonb(${attempts}::text))
            WHERE request_id = ${requestId}::uuid`;
          }
        });

        expect(await ledger.auditConservation()).toMatchObject({
          ok: false,
          reservation_mismatches: 1,
          supplier_ledger_mismatches: 0,
        });

        if (leaseId && healthyIdleLease) {
          expect(await ledger.sweepExpiredLeases()).toBe(1);
          const [retained] = await db<
            {
              hold_state: string;
              supplier_lease_id: string | null;
              lease_state: string;
              remaining_atoms: string;
            }[]
          >`SELECT h.state AS hold_state, h.supplier_lease_id, l.state AS lease_state, l.remaining_atoms::text
          FROM public.billing_holds h JOIN public.supplier_leases l ON l.id = ${leaseId}::uuid
          WHERE h.request_id = ${requestId}::uuid`;
          expect(retained).toEqual({
            hold_state: holdState,
            supplier_lease_id: leaseId,
            lease_state: "ACTIVE",
            remaining_atoms: "19",
          });
          const [closed] = await db<{ state: string }[]>`
          SELECT state FROM public.supplier_leases WHERE id = ${healthyIdleLease}::uuid`;
          expect(closed).toEqual({ state: "CLOSED" });
          expect(await ledger.getSupplierBalance(account.id, "USD")).toMatchObject({
            reserved_atoms: "19",
          });
          await expect(ledger.releaseHold(requestId)).rejects.toThrow("cannot back hold");
          expect(
            await ledger.commitTerminal(
              makeChatCommit(fixture, requestId, attemptId, fixture.billingAccount.id, "6", "4"),
            ),
          ).toMatchObject({ ok: false, code: "invalid_state" });
          if (holdState === "HELD") {
            await expect(ledger.markUnknown(requestId)).rejects.toThrow("cannot back hold");
            await db`UPDATE public.billing_holds SET expires_at = now() WHERE request_id = ${requestId}::uuid`;
            expect(await ledger.sweepTimedOutHolds(1)).toBe(0);
          }
        }

        await db.begin(async (tx) => {
          await tx`UPDATE public.billing_holds SET supplier_holds = ${original.supplier_holds}::text::jsonb
          WHERE request_id = ${requestId}::uuid`;
          if (!keepCellReserve) {
            await tx`UPDATE public.supplier_cells SET reserved_atoms = 19
            WHERE account_id = ${account.id}::uuid AND currency = 'USD' AND cell = ${cell}`;
          }
        });
        expect(await ledger.auditConservation()).toMatchObject({
          ok: true,
          reservation_mismatches: 0,
        });
        if (leaseId) {
          expect(await ledger.sweepExpiredLeases()).toBe(1);
          expect(await ledger.auditConservation()).toMatchObject({
            ok: true,
            reservation_mismatches: 0,
          });
        }
      },
    ),
);

test("control: an unleased unknown hold with a manually resolved supplier attempt still passes conservation", () =>
  withUnleasedSupplierHold("19", async ({ ledger, requestId, db }) => {
    expect(await ledger.markUnknown(requestId)).toBe(true);
    const [row] = await db<{ attempt_id: string }[]>`
      SELECT supplier_holds->0->>'attempt_id' AS attempt_id
      FROM public.billing_holds WHERE request_id = ${requestId}::uuid`;
    expect(
      await ledger.resolveSupplierAttempt({
        request_id: requestId,
        attempt_id: row!.attempt_id,
        action: "SETTLE",
        supplier_cost_atoms: "7",
        evidence_ref: "resolved-supplier-control",
        reason: "supplier settled before customer resolution",
        actor: "ops",
      }),
    ).toMatchObject({ ok: true, state: "SETTLED" });
    expect(await ledger.auditConservation()).toMatchObject({
      ok: true,
      reservation_mismatches: 0,
      unknown_holds: 1,
    });
  }));

test.each(["non-empty-lot-allocations", "currency-mismatch"] as const)(
  "symptom: an open wallet-leased hold with %s passes conservation",
  (defect) =>
    withUnleasedSupplierHold("19", async ({ db, ledger, requestId }) => {
      const leaseId = crypto.randomUUID();
      const [original] = await db<{ lot_allocations: string }[]>`
        SELECT lot_allocations::text FROM public.billing_holds WHERE request_id = ${requestId}::uuid`;
      if (!original) throw new Error("Expected original lot allocations");
      await db.begin(async (tx) => {
        await tx`INSERT INTO public.wallet_leases (id, node_id, wallet_id, currency, expires_at, remaining_atoms, lot_allocations)
          SELECT ${leaseId}::uuid, 'audit-wallet-lease-meta', wallet_id, 'PTS', now() + interval '1 minute', held_atoms, lot_allocations
          FROM public.billing_holds WHERE request_id = ${requestId}::uuid`;
        await tx`UPDATE public.billing_holds SET wallet_lease_id = ${leaseId}::uuid, lot_allocations = '[]'::jsonb
          WHERE request_id = ${requestId}::uuid`;
      });
      expect(await ledger.auditConservation()).toMatchObject({
        ok: true,
        reservation_mismatches: 0,
      });

      if (defect === "non-empty-lot-allocations") {
        await db`UPDATE public.billing_holds SET lot_allocations = ${original.lot_allocations}::text::jsonb
          WHERE request_id = ${requestId}::uuid`;
      } else {
        await db`UPDATE public.wallet_leases SET currency = 'USD' WHERE id = ${leaseId}::uuid`;
      }
      expect(await ledger.auditConservation()).toMatchObject({
        ok: false,
        reservation_mismatches: 1,
      });

      if (defect === "non-empty-lot-allocations") {
        await db`UPDATE public.billing_holds SET lot_allocations = '[]'::jsonb
          WHERE request_id = ${requestId}::uuid`;
      } else {
        await db`UPDATE public.wallet_leases SET currency = 'PTS' WHERE id = ${leaseId}::uuid`;
      }
      expect(await ledger.auditConservation()).toMatchObject({
        ok: true,
        reservation_mismatches: 0,
      });
    }),
);
