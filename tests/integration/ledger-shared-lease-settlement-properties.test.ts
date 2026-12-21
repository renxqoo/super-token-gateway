import { expect, test } from "bun:test";
import type { SQL } from "bun";
import {
  createLedgerEngine,
  type AcquireHoldInput,
  type CommitTerminalInput,
} from "@gateway/ledger";
import { acquireChatHold, seedFixture, withLedgerDb } from "./ledger-fixture.ts";
import { lockLeaseAdvisoryTx } from "../../packages/ledger/src/lease-advisory.ts";

type AdmissionDiscount = Pick<AcquireHoldInput, "discount_numerator" | "discount_denominator">;

type SharedLeasedSettlement = {
  db: SQL;
  owner: ReturnType<typeof createLedgerEngine>;
  worker: ReturnType<typeof createLedgerEngine>;
  terminal: CommitTerminalInput;
  walletLeaseId: string;
  supplierLeaseId: string;
  reserve(discount?: AdmissionDiscount): Promise<{ request_id: string; attempt_id: string }>;
};

function withSharedLeasedSettlement(
  input: string,
  output: string,
  run: (fixture: SharedLeasedSettlement) => Promise<void>,
) {
  return withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const owner = createLedgerEngine(db, { leaseIdleReleaseMs: 60_000, leaseTtlMs: 60_000 });
    const worker = createLedgerEngine(db, { enableLeases: false });
    try {
      await owner.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        kind: "CASH",
        external_ref: "shared-lease-settlement",
        amount_atoms: "100000",
      });
      async function reserve(discount: AdmissionDiscount = {}) {
        const request_id = crypto.randomUUID();
        const attempt_id = crypto.randomUUID();
        expect(
          await owner.acquireHold({
            request_id,
            attempt_id,
            billing_account_id: f.billingAccount.id,
            currency: "PTS",
            operation: "chat",
            model: "gpt-4o",
            idempotency_key: null,
            fingerprint: request_id,
            customer_atoms: "200",
            supplier_account_id: f.accountA.id,
            supplier_channel_id: f.channelA.id,
            supplier_currency: "USD",
            supplier_atoms: "100",
            expires_at: new Date(Date.now() + 60_000).toISOString(),
            ...discount,
          }),
        ).toMatchObject({ ok: true });
        return { request_id, attempt_id };
      }
      const warm = await Promise.all(Array.from({ length: 16 }, () => reserve()));
      await Promise.all(warm.map(({ request_id }) => owner.releaseHold(request_id)));
      const { request_id, attempt_id } = await reserve();
      const [leases] = await db<{ wallet_lease_id: string; supplier_lease_id: string }[]>`
        SELECT wallet_lease_id, supplier_lease_id FROM public.billing_holds WHERE request_id = ${request_id}::uuid`;
      if (!leases?.wallet_lease_id || !leases?.supplier_lease_id) {
        throw new Error("Missing settlement leases");
      }
      const terminal: CommitTerminalInput = {
        request_id,
        billing_account_id: f.billingAccount.id,
        selected_attempt_id: attempt_id,
        channel_id: f.channelA.id,
        billing_price_id: f.flatBillingPrice.id,
        cost_version_id: f.costPrice.id,
        usage: { input_tokens: input, output_tokens: output },
        billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
        billing_basis: "PROVIDER_USAGE",
        supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
        supplier_currency: "USD",
      };
      await run({
        db,
        owner,
        worker,
        terminal,
        walletLeaseId: leases.wallet_lease_id,
        supplierLeaseId: leases.supplier_lease_id,
        reserve,
      });
    } finally {
      await Promise.all([owner.drain(), worker.drain()]);
    }
  });
}

test.each(
  (["single allocation", "split allocation", "direct"] as const).flatMap((shape) =>
    (["wallet", "supplier"] as const).map((side) => [shape, side] as const),
  ),
)(
  "symptom: %s settlement debits an overcommitted shared %s lease and strips coverage from its peer hold",
  (shape, side) =>
    withSharedLeasedSettlement(
      "100",
      "100",
      async ({ db, owner, worker, terminal, walletLeaseId, supplierLeaseId, reserve }) => {
        const peer = await reserve();
        const [peerLeases] = await db<{ wallet_lease_id: string; supplier_lease_id: string }[]>`
          SELECT wallet_lease_id, supplier_lease_id FROM public.billing_holds
          WHERE request_id = ${peer.request_id}::uuid`;
        expect(peerLeases).toEqual({
          wallet_lease_id: walletLeaseId,
          supplier_lease_id: supplierLeaseId,
        });
        const engine = shape === "direct" ? worker : owner;
        const setSharedLeaseShortfall = (delta: bigint) =>
          db.begin(async (tx) => {
            if (side === "wallet") {
              const [lease] = await tx<
                { wallet_id: string; remaining_atoms: string; lot_id: string }[]
              >`SELECT wallet_id, remaining_atoms::text, lot_allocations->0->>'lot_id' AS lot_id
                FROM public.wallet_leases WHERE id = ${walletLeaseId}::uuid`;
              if (!lease) throw new Error("Expected active wallet lease");
              const target = 400n - delta;
              const release = BigInt(lease.remaining_atoms) - target;
              const allocations =
                shape === "split allocation"
                  ? [
                      { lot_id: lease.lot_id, amount_atoms: "100", expires_at_ms: null },
                      {
                        lot_id: lease.lot_id,
                        amount_atoms: (target - 100n).toString(),
                        expires_at_ms: null,
                      },
                    ]
                  : [
                      {
                        lot_id: lease.lot_id,
                        amount_atoms: target.toString(),
                        expires_at_ms: null,
                      },
                    ];
              await tx`UPDATE public.wallet_leases
                SET remaining_atoms = ${target.toString()}::numeric,
                  lot_allocations = ${allocations}::jsonb
                WHERE id = ${walletLeaseId}::uuid`;
              await tx`UPDATE public.wallets
                SET available_atoms = available_atoms + ${release.toString()}::numeric,
                  reserved_atoms = reserved_atoms - ${release.toString()}::numeric
                WHERE id = ${lease.wallet_id}::uuid`;
              await tx`UPDATE public.wallet_lots
                SET available_atoms = available_atoms + ${release.toString()}::numeric,
                  reserved_atoms = reserved_atoms - ${release.toString()}::numeric
                WHERE id = ${lease.lot_id}::uuid`;
            } else {
              const [lease] = await tx<
                { account_id: string; currency: string; cell: number; remaining_atoms: string }[]
              >`SELECT account_id, currency, cell, remaining_atoms::text
                FROM public.supplier_leases WHERE id = ${supplierLeaseId}::uuid`;
              if (!lease) throw new Error("Expected active supplier lease");
              const target = 200n - delta;
              const release = BigInt(lease.remaining_atoms) - target;
              if (shape === "split allocation") {
                await tx`UPDATE public.wallet_leases SET lot_allocations = jsonb_build_array(
                  jsonb_set(lot_allocations->0, '{amount_atoms}', '"100"'::jsonb),
                  jsonb_set(lot_allocations->0, '{amount_atoms}', to_jsonb((remaining_atoms - 100)::text)))
                  WHERE id = ${walletLeaseId}::uuid AND jsonb_array_length(lot_allocations) = 1`;
              }
              await tx`UPDATE public.supplier_leases
                SET remaining_atoms = ${target.toString()}::numeric
                WHERE id = ${supplierLeaseId}::uuid`;
              await tx`UPDATE public.supplier_cells
                SET reserved_atoms = reserved_atoms - ${release.toString()}::numeric
                WHERE account_id = ${lease.account_id}::uuid AND currency = ${lease.currency} AND cell = ${lease.cell}`;
            }
          });

        await setSharedLeaseShortfall(1n);
        expect(await worker.auditConservation()).toMatchObject({
          ok: false,
          reservation_mismatches: 1,
        });
        const leaseSnapshot = () =>
          db`SELECT w.remaining_atoms::text AS wallet_remaining, w.spent_atoms::text AS wallet_spent,
            s.remaining_atoms::text AS supplier_remaining, s.spent_atoms::text AS supplier_spent
            FROM public.wallet_leases w CROSS JOIN public.supplier_leases s
            WHERE w.id = ${walletLeaseId}::uuid AND s.id = ${supplierLeaseId}::uuid`;
        const before = await leaseSnapshot();

        expect(await engine.commitTerminal(terminal)).toMatchObject({
          ok: false,
          code: "invalid_state",
        });
        expect(await leaseSnapshot()).toEqual(before);
        const openHolds = await db<
          {
            request_id: string;
            state: string;
            wallet_lease_id: string;
            supplier_lease_id: string;
          }[]
        >`
          SELECT request_id, state, wallet_lease_id, supplier_lease_id
          FROM public.billing_holds
          WHERE request_id IN (${terminal.request_id}::uuid, ${peer.request_id}::uuid)
          ORDER BY request_id`;
        expect(openHolds).toHaveLength(2);
        for (const hold of openHolds) {
          expect(hold).toMatchObject({
            state: "HELD",
            wallet_lease_id: walletLeaseId,
            supplier_lease_id: supplierLeaseId,
          });
        }
        const [charges] = await db<{ count: number }[]>`
          SELECT count(*)::int AS count FROM public.billing_charges
          WHERE request_id IN (${terminal.request_id}::uuid, ${peer.request_id}::uuid)`;
        expect(charges).toEqual({ count: 0 });

        await setSharedLeaseShortfall(0n);
        expect(await worker.auditConservation()).toMatchObject({ ok: true });

        const firstSettled = await engine.commitTerminal(terminal);
        expect(firstSettled).toMatchObject({
          ok: true,
          replayed: false,
          customer_atoms: "200",
          supplier_cost_atoms: "100",
        });
        const peerSettled = await engine.commitTerminal({
          ...terminal,
          request_id: peer.request_id,
          selected_attempt_id: peer.attempt_id,
        });
        expect(peerSettled).toMatchObject({
          ok: true,
          replayed: false,
          customer_atoms: "200",
          supplier_cost_atoms: "100",
        });
        if (!firstSettled.ok) throw new Error(firstSettled.message);
        expect(await worker.commitTerminal(terminal)).toEqual({ ...firstSettled, replayed: true });
        expect(await worker.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
      },
    ),
);

test.each(["wallet", "supplier"] as const)(
  "symptom: fast leased settlement ignores a concurrent admission overcommit on %s lease",
  (side) =>
    withSharedLeasedSettlement(
      "100",
      "100",
      async ({ db, owner, worker, terminal, walletLeaseId, supplierLeaseId, reserve }) => {
        const peer = await reserve();
        const leaseTable =
          side === "wallet" ? db`public.wallet_leases` : db`public.supplier_leases`;
        const leaseId = side === "wallet" ? walletLeaseId : supplierLeaseId;
        const [lease] = await db<{ remaining_atoms: string }[]>`
          SELECT remaining_atoms::text FROM ${leaseTable} WHERE id = ${leaseId}::uuid`;
        if (!lease) throw new Error("Expected active shared lease");
        const overcommitAmount = (BigInt(lease.remaining_atoms) - 199n).toString();
        const overcommitSupplierAmount = (BigInt(lease.remaining_atoms) - 99n).toString();
        const setPeerClaim = (tx: SQL, amount: string) =>
          side === "wallet"
            ? tx`UPDATE public.billing_holds SET held_atoms = ${amount}::numeric WHERE request_id = ${peer.request_id}::uuid`
            : tx`UPDATE public.billing_holds SET supplier_holds = jsonb_set(supplier_holds, '{0,held_atoms}', to_jsonb(${amount}::text)) WHERE request_id = ${peer.request_id}::uuid`;

        let settling: ReturnType<typeof owner.commitTerminal> | undefined;
        try {
          await db.begin(async (tx) => {
            await lockLeaseAdvisoryTx(tx, side, [leaseId]);
            const [blocker] = await tx<{ pid: number }[]>`
              SELECT pg_backend_pid() AS pid FROM ${leaseTable} WHERE id = ${leaseId}::uuid FOR KEY SHARE`;
            if (!blocker) throw new Error("Expected KEY SHARE admission lock");
            await setPeerClaim(tx, side === "wallet" ? overcommitAmount : overcommitSupplierAmount);
            settling = owner.commitTerminal(terminal);
            void settling.catch(() => undefined);
            const deadline = performance.now() + 2_000;
            while (performance.now() < deadline) {
              const [blocked] = await db`
                SELECT pid FROM pg_stat_activity
                WHERE datname = current_database() AND ${blocker.pid} = ANY(pg_blocking_pids(pid))
                  AND query LIKE '%public.commit_leased_batch%'`;
              if (blocked) return;
              await Bun.sleep(10);
            }
            throw new Error(`Fast settlement did not wait for ${side} lease KEY SHARE lock`);
          });
        } catch (error) {
          await settling?.catch(() => undefined);
          throw error;
        }
        expect(await settling).toMatchObject({ ok: false, code: "invalid_state" });
        await setPeerClaim(db, side === "wallet" ? "200" : "100");
        expect(await owner.commitTerminal(terminal)).toMatchObject({
          ok: true,
          customer_atoms: "200",
          supplier_cost_atoms: "100",
        });
        expect(
          await owner.commitTerminal({
            ...terminal,
            request_id: peer.request_id,
            selected_attempt_id: peer.attempt_id,
          }),
        ).toMatchObject({
          ok: true,
          customer_atoms: "200",
          supplier_cost_atoms: "100",
        });
        expect(await worker.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
      },
    ),
);

test.each(
  (["single allocation", "split allocation"] as const).flatMap((shape) =>
    (["null-account", "null-currency", "missing-cell", "missing-held-atoms"] as const).map(
      (defect) => [shape, defect] as const,
    ),
  ),
)(
  "symptom: %s leased settlement accepts a shared supplier lease whose peer hold has %s via SQL NULL bool_and bypass",
  (shape, defect) =>
    withSharedLeasedSettlement(
      "11",
      "9",
      async ({ db, owner, worker, terminal, walletLeaseId, supplierLeaseId, reserve }) => {
        const peer = await reserve();
        if (shape === "split allocation") {
          await db`UPDATE public.wallet_leases SET lot_allocations = jsonb_build_array(
            jsonb_set(lot_allocations->0, '{amount_atoms}', '"100"'::jsonb),
            jsonb_set(lot_allocations->0, '{amount_atoms}', to_jsonb((remaining_atoms - 100)::text)))
            WHERE id = ${walletLeaseId}::uuid`;
        }
        const [snapshot] = await db<{ supplier_holds: string }[]>`
          SELECT supplier_holds::text FROM public.billing_holds WHERE request_id = ${peer.request_id}::uuid`;
        if (!snapshot) throw new Error("Expected peer supplier_holds snapshot");

        if (defect === "null-account") {
          await db`UPDATE public.billing_holds
            SET supplier_holds = jsonb_set(supplier_holds, '{0,account_id}', 'null'::jsonb)
            WHERE request_id = ${peer.request_id}::uuid`;
        } else if (defect === "null-currency") {
          await db`UPDATE public.billing_holds
            SET supplier_holds = jsonb_set(supplier_holds, '{0,currency}', 'null'::jsonb)
            WHERE request_id = ${peer.request_id}::uuid`;
        } else if (defect === "missing-cell") {
          await db`UPDATE public.billing_holds
            SET supplier_holds = jsonb_build_array((supplier_holds->0) - 'cell')
            WHERE request_id = ${peer.request_id}::uuid`;
        } else {
          await db`UPDATE public.billing_holds
            SET supplier_holds = jsonb_build_array((supplier_holds->0) - 'held_atoms')
            WHERE request_id = ${peer.request_id}::uuid`;
        }

        expect(await worker.auditConservation()).toMatchObject({
          ok: false,
          reservation_mismatches: 1,
        });
        expect(await owner.commitTerminal(terminal)).toMatchObject({
          ok: false,
          code: "invalid_state",
        });
        const [untouched] = await db<{ state: string; supplier_lease_id: string | null }[]>`
          SELECT state, supplier_lease_id::text FROM public.billing_holds
          WHERE request_id = ${terminal.request_id}::uuid`;
        expect(untouched).toEqual({ state: "HELD", supplier_lease_id: supplierLeaseId });

        await db`UPDATE public.billing_holds SET supplier_holds = ${snapshot.supplier_holds}::text::jsonb
          WHERE request_id = ${peer.request_id}::uuid`;
        expect(await owner.commitTerminal(terminal)).toMatchObject({
          ok: true,
          customer_atoms: "20",
          supplier_cost_atoms: "10",
        });
        expect(
          await owner.commitTerminal({
            ...terminal,
            request_id: peer.request_id,
            selected_attempt_id: peer.attempt_id,
          }),
        ).toMatchObject({
          ok: true,
          customer_atoms: "20",
          supplier_cost_atoms: "10",
        });
        expect(await worker.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
      },
    ),
);

test.each(["fast", "unknown", "single"] as const)(
  "symptom: direct %s switch accepts a hold containing a malformed sibling attempt state",
  (mode) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        kind: "CASH",
        external_ref: `direct-switch-bogus-${mode}`,
        amount_atoms: "100",
      });
      const hold = await acquireChatHold(
        f.ledger,
        f,
        f.billingAccount.id,
        new Date(Date.now() + 60_000).toISOString(),
        { customer_atoms: "15", supplier_atoms: "37" },
      );
      expect(hold.res).toMatchObject({ ok: true, replayed: false });
      const bogusSibling = { attempt_id: crypto.randomUUID(), state: "BOGUS" };
      await db`UPDATE public.billing_holds
        SET supplier_holds = jsonb_build_array(${bogusSibling}::jsonb) || supplier_holds
        WHERE request_id = ${hold.requestId}::uuid`;
      expect(await f.ledger.auditConservation()).toMatchObject({
        ok: false,
        reservation_mismatches: 1,
      });

      const beforeA = await f.ledger.getSupplierBalance(f.accountA.id, "USD");
      const beforeB = await f.ledger.getSupplierBalance(f.accountB.id, "USD");
      const nextAttempt = crypto.randomUUID();
      const switched = await f.ledger.switchSupplierAttempt({
        request_id: hold.requestId,
        failed_attempt_id: hold.attemptId,
        failed_outcome: mode === "unknown" ? "UNKNOWN" : "FAILED",
        next_attempt_id: nextAttempt,
        next_account_id: f.accountB.id,
        next_channel_id: f.channelB.id,
        next_currency: "USD",
        next_supplier_atoms: "37",
        ...(mode === "single" ? { required_customer_atoms: "20" } : {}),
      });
      expect(switched).toMatchObject({ ok: false, code: "hold_not_active" });
      expect(await f.ledger.getSupplierBalance(f.accountA.id, "USD")).toEqual(beforeA);
      expect(await f.ledger.getSupplierBalance(f.accountB.id, "USD")).toEqual(beforeB);

      await db`UPDATE public.billing_holds SET supplier_holds = supplier_holds - 0
        WHERE request_id = ${hold.requestId}::uuid`;
      expect(
        await f.ledger.switchSupplierAttempt({
          request_id: hold.requestId,
          failed_attempt_id: hold.attemptId,
          failed_outcome: mode === "unknown" ? "UNKNOWN" : "FAILED",
          next_attempt_id: nextAttempt,
          next_account_id: f.accountB.id,
          next_channel_id: f.channelB.id,
          next_currency: "USD",
          next_supplier_atoms: "37",
          ...(mode === "single" ? { required_customer_atoms: "20" } : {}),
        }),
      ).toMatchObject({ ok: true });
      expect(await f.ledger.releaseHold(hold.requestId)).toBe(true);
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    }),
);
