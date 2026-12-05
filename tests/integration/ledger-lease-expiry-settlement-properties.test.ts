import { expect, spyOn, test } from "bun:test";
import type { SQL } from "bun";
import { createLedgerEngine, type CommitTerminalInput } from "@gateway/ledger";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

type LeasedSettlement = {
  db: SQL;
  owner: ReturnType<typeof createLedgerEngine>;
  worker: ReturnType<typeof createLedgerEngine>;
  terminal: CommitTerminalInput;
  walletLeaseId: string;
  supplierLeaseId: string;
  supplierAccountId: string;
};

function withLeasedSettlement(
  input: string,
  output: string,
  run: (fixture: LeasedSettlement) => Promise<void>,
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
        external_ref: "expiry-fence",
        amount_atoms: "100000",
      });
      async function reserve() {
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
          }),
        ).toMatchObject({ ok: true });
        return { request_id, attempt_id };
      }
      const warm = await Promise.all(Array.from({ length: 16 }, reserve));
      await Promise.all(warm.map(({ request_id }) => owner.releaseHold(request_id)));
      const { request_id, attempt_id } = await reserve();
      const [leases] = await db<
        { wallet_lease_id: string; supplier_lease_id: string }[]
      >`SELECT wallet_lease_id, supplier_lease_id
        FROM public.billing_holds WHERE request_id=${request_id}`;
      expect(leases).toMatchObject({
        wallet_lease_id: expect.any(String),
        supplier_lease_id: expect.any(String),
      });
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
      if (!leases) throw new Error("Missing settlement leases");
      await run({
        db,
        owner,
        worker,
        terminal,
        walletLeaseId: leases.wallet_lease_id,
        supplierLeaseId: leases.supplier_lease_id,
        supplierAccountId: f.accountA.id,
      });
    } finally {
      await Promise.all([owner.drain(), worker.drain()]);
    }
  });
}

test.each([
  ["wallet", 1, "11", "9", "20", "10"],
  ["supplier", 1, "13", "8", "21", "11"],
  ["both", 2, "15", "8", "23", "12"],
] as const)(
  "symptom: terminal settlement resurrects expired %s leases and blocks takeover",
  (side, expectedTakeovers, input, output, customerAtoms, supplierAtoms) =>
    withLeasedSettlement(
      input,
      output,
      async ({
        db,
        owner,
        worker,
        terminal,
        walletLeaseId,
        supplierLeaseId,
        supplierAccountId,
      }) => {
        if (side !== "supplier")
          await db`UPDATE public.wallet_leases SET expires_at=clock_timestamp()-interval '1 second'
          WHERE id=${walletLeaseId}`;
        if (side !== "wallet")
          await db`UPDATE public.supplier_leases SET expires_at=clock_timestamp()-interval '1 second'
          WHERE id=${supplierLeaseId}`;

        const committed = await owner.commitTerminal(terminal);
        expect(committed).toMatchObject({
          ok: true,
          replayed: false,
          customer_atoms: customerAtoms,
          supplier_cost_atoms: supplierAtoms,
        });
        expect(await worker.sweepExpiredLeases()).toBe(expectedTakeovers);
        if (!committed.ok) throw new Error(committed.message);
        expect(await worker.commitTerminal(terminal)).toEqual({ ...committed, replayed: true });

        await db`UPDATE public.wallet_leases SET expires_at=clock_timestamp()-interval '1 second'
        WHERE id=${walletLeaseId} AND state='ACTIVE'`;
        await db`UPDATE public.supplier_leases SET expires_at=clock_timestamp()-interval '1 second'
        WHERE id=${supplierLeaseId} AND state='ACTIVE'`;
        expect(await worker.sweepExpiredLeases()).toBe(2 - expectedTakeovers);
        expect(await worker.getWallet(terminal.billing_account_id!, "PTS")).toMatchObject({
          available_atoms: String(100000n - BigInt(customerAtoms)),
          reserved_atoms: "0",
          spent_atoms: customerAtoms,
        });
        expect(await worker.getSupplierBalance(supplierAccountId, "USD")).toMatchObject({
          reserved_atoms: "0",
          spent_atoms: supplierAtoms,
        });
        expect(await worker.auditConservation()).toMatchObject({
          ok: true,
          open_holds: 0,
          unknown_holds: 0,
        });
      },
    ),
);

test.each([-3_600_000, 3_600_000])(
  "symptom: a gateway clock offset of %d ms changes the durable lease renewal deadline",
  (offsetMs) =>
    withLeasedSettlement(
      "11",
      "9",
      async ({ db, owner, worker, terminal, walletLeaseId, supplierLeaseId }) => {
        await db`UPDATE public.wallet_leases SET expires_at=clock_timestamp()+interval '12 seconds'
      WHERE id=${walletLeaseId}`;
        await db`UPDATE public.supplier_leases SET expires_at=clock_timestamp()+interval '12 seconds'
      WHERE id=${supplierLeaseId}`;
        const now = Date.now;
        const clock = spyOn(Date, "now").mockImplementation(() => now() + offsetMs);
        const committed = await owner.commitTerminal(terminal).finally(() => clock.mockRestore());
        expect(committed).toMatchObject({
          ok: true,
          replayed: false,
          customer_atoms: "20",
          supplier_cost_atoms: "10",
        });
        const [renewals] = await db`SELECT
      (SELECT expires_at BETWEEN now()+interval '50 seconds' AND now()+interval '61 seconds'
       FROM public.wallet_leases WHERE id=${walletLeaseId}) AS wallet_renewed,
      (SELECT expires_at BETWEEN now()+interval '50 seconds' AND now()+interval '61 seconds'
       FROM public.supplier_leases WHERE id=${supplierLeaseId}) AS supplier_renewed`;
        expect(renewals).toEqual({ wallet_renewed: true, supplier_renewed: true });
        if (!committed.ok) throw new Error(committed.message);
        expect(await worker.commitTerminal(terminal)).toEqual({ ...committed, replayed: true });
      },
    ),
);

test.each(["wallet", "supplier"] as const)(
  "symptom: background %s renewal takes effect after its row lock wait crosses expiry",
  (side) =>
    withLeasedSettlement(
      "11",
      "9",
      async ({ db, owner, worker, terminal, walletLeaseId, supplierLeaseId }) => {
        const table = db(side === "wallet" ? "public.wallet_leases" : "public.supplier_leases");
        const leaseId = side === "wallet" ? walletLeaseId : supplierLeaseId;
        const [lease] = await db<{ expires_at: Date }[]>`UPDATE ${table}
        SET expires_at=clock_timestamp()+interval '2 seconds' WHERE id=${leaseId}
        RETURNING expires_at`;
        const [renewal] = await db.begin(async (tx) => {
          const [lock] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid FROM ${table}
          WHERE id=${leaseId} FOR NO KEY UPDATE`;
          const now = Date.now;
          const clock = spyOn(Date, "now").mockImplementation(() => now() + 60_000);
          try {
            const deadline = performance.now() + 1500;
            while (performance.now() < deadline) {
              const blocked = await db<{ pid: number }[]>`SELECT pid FROM pg_stat_activity
              WHERE datname=current_database() AND ${lock!.pid}=ANY(pg_blocking_pids(pid))
                AND query LIKE '%WITH eligible AS MATERIALIZED%'`;
              if (blocked.length > 0) {
                const [timing] =
                  await tx`SELECT clock_timestamp()<${lease!.expires_at} AS still_valid`;
                expect(timing).toEqual({ still_valid: true });
                await tx`SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM
                (${lease!.expires_at}::timestamptz - clock_timestamp()))) + 0.02)`;
                return [blocked[0]!.pid] as const;
              }
              await Bun.sleep(10);
            }
            throw new Error("Renewal did not attempt to acquire the held row lock");
          } finally {
            clock.mockRestore();
          }
        });
        const deadline = performance.now() + 1500;
        for (;;) {
          const [backend] = await db`SELECT pid FROM pg_stat_activity
            WHERE pid=${renewal} AND pid <> pg_backend_pid() AND state='active'
              AND query LIKE '%WITH eligible AS MATERIALIZED%'`;
          if (!backend) break;
          if (performance.now() >= deadline) throw new Error("Renewal did not complete");
          await Bun.sleep(10);
        }
        expect(await worker.sweepExpiredLeases()).toBe(1);
        expect(await owner.commitTerminal(terminal)).toMatchObject({
          ok: true,
          replayed: false,
          customer_atoms: "20",
          supplier_cost_atoms: "10",
        });
        expect(await worker.commitTerminal(terminal)).toMatchObject({
          ok: true,
          replayed: true,
          customer_atoms: "20",
          supplier_cost_atoms: "10",
        });
      },
    ),
);
