import { expect, spyOn, test } from "bun:test";
import type { SQL } from "bun";
import {
  createLedgerEngine,
  migrate,
  type AcquireHoldInput,
  type CommitTerminalInput,
} from "@gateway/ledger";
import { migrateGatewayThrough, seedFixture, withLedgerDb } from "./ledger-fixture.ts";

type AdmissionDiscount = Pick<AcquireHoldInput, "discount_numerator" | "discount_denominator">;

type LeasedSettlement = {
  db: SQL;
  owner: ReturnType<typeof createLedgerEngine>;
  worker: ReturnType<typeof createLedgerEngine>;
  terminal: CommitTerminalInput;
  walletLeaseId: string;
  supplierLeaseId: string;
  supplierAccountId: string;
  altSupplierAccountId: string;
  altChannelId: string;
  reserve(
    discount?: AdmissionDiscount,
    supplier?: { account_id: string; channel_id: string },
  ): Promise<{ request_id: string; attempt_id: string }>;
};

function withLeasedSettlement(
  input: string,
  output: string,
  run: (fixture: LeasedSettlement) => Promise<void>,
  initialize?: (db: SQL) => Promise<void>,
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
      async function reserve(
        discount: AdmissionDiscount = {},
        supplier?: { account_id: string; channel_id: string },
      ) {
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
            supplier_account_id: supplier?.account_id ?? f.accountA.id,
            supplier_channel_id: supplier?.channel_id ?? f.channelA.id,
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
        altSupplierAccountId: f.accountB.id,
        altChannelId: f.channelB.id,
        reserve,
      });
    } finally {
      await Promise.all([owner.drain(), worker.drain()]);
    }
  }, initialize);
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

test.each([
  ["single allocation", "wallet lot"],
  ["split allocation", "wallet lot"],
  ["single allocation", "supplier cell"],
  ["split allocation", "supplier cell"],
  ["single allocation", "supplier scope"],
  ["split allocation", "supplier scope"],
  ["single allocation", "shared supplier cell"],
  ["split allocation", "shared supplier cell"],
  ["direct", "shared supplier cell"],
  ["single allocation", "direct supplier peer"],
  ["split allocation", "direct supplier peer"],
  ["direct", "direct supplier peer"],
  ["single allocation", "fractional supplier cell"],
  ["split allocation", "fractional supplier cell"],
  ["direct", "fractional supplier cell"],
  ["single allocation", "null supplier attempt"],
  ["split allocation", "null supplier attempt"],
  ["direct", "null supplier attempt"],
] as const)(
  "symptom: leased settlement consumes unbacked %s funding with a %s defect",
  (shape, defect) =>
    withLeasedSettlement(
      "11",
      "9",
      async ({
        db,
        owner,
        worker,
        terminal,
        walletLeaseId,
        supplierLeaseId,
        altSupplierAccountId,
        altChannelId,
        reserve,
      }) => {
        if (shape === "split allocation") {
          await db`UPDATE public.wallet_leases SET lot_allocations = jsonb_build_array(
          jsonb_set(lot_allocations->0, '{amount_atoms}', '"11"'::jsonb),
          jsonb_set(lot_allocations->0, '{amount_atoms}', to_jsonb((remaining_atoms - 11)::text)))
          WHERE id = ${walletLeaseId}::uuid`;
        }
        const request = terminal.request_id;
        const engine = shape === "direct" ? worker : owner;
        const otherLeaseId = crypto.randomUUID();
        const [wallet] = await db<{ lot_id: string; reserved_atoms: string }[]>`
        SELECT lot.id AS lot_id, lot.reserved_atoms::text FROM public.wallet_leases lease
        JOIN public.wallet_lots lot ON lot.id = (lease.lot_allocations->0->>'lot_id')::uuid
        WHERE lease.id = ${walletLeaseId}::uuid`;
        const [supplier] = await db<
          { account_id: string; currency: string; cell: number; reserved_atoms: string }[]
        >`
        SELECT cell.account_id, cell.currency, cell.cell, cell.reserved_atoms::text
        FROM public.supplier_leases lease JOIN public.supplier_cells cell USING (account_id, currency, cell)
        WHERE lease.id = ${supplierLeaseId}::uuid`;
        if (!wallet || !supplier) throw new Error("Expected both funded lease sources");
        expect(await owner.auditConservation()).toMatchObject({ ok: true });
        if (defect === "wallet lot") {
          await db`UPDATE public.wallet_lots SET reserved_atoms = reserved_atoms - 1, available_atoms = available_atoms + 1
          WHERE id = ${wallet.lot_id}::uuid`;
        } else if (defect === "supplier cell") {
          await db`UPDATE public.supplier_cells SET reserved_atoms = reserved_atoms - 1
          WHERE account_id = ${supplier.account_id}::uuid AND currency = ${supplier.currency} AND cell = ${supplier.cell}`;
        } else if (defect === "shared supplier cell") {
          await db.begin(async (tx) => {
            await tx`INSERT INTO public.supplier_leases (id, node_id, account_id, currency, cell, remaining_atoms, expires_at)
              VALUES (${otherLeaseId}::uuid, 'shared-cell-fixture', ${supplier.account_id}::uuid,
                ${supplier.currency}, ${supplier.cell}, 20, now() + interval '1 minute')`;
            await tx`UPDATE public.supplier_cells SET reserved_atoms = reserved_atoms + 19
              WHERE account_id = ${supplier.account_id}::uuid AND currency = ${supplier.currency} AND cell = ${supplier.cell}`;
          });
          expect(await owner.auditConservation()).toMatchObject({
            ok: false,
            reservation_mismatches: 1,
          });
        } else if (defect === "direct supplier peer") {
          const peer = await reserve();
          const [attached] = await db`SELECT supplier_lease_id FROM public.billing_holds
            WHERE request_id = ${peer.request_id}::uuid`;
          expect(attached).toEqual({ supplier_lease_id: supplierLeaseId });
          expect(await owner.markUnknown(peer.request_id)).toBe(true);
          expect(await owner.releaseHold(peer.request_id, "CUSTOMER")).toBe(true);
          expect(await owner.auditConservation()).toMatchObject({ ok: true });
          await db`UPDATE public.supplier_cells SET reserved_atoms = reserved_atoms - 1
            WHERE account_id = ${supplier.account_id}::uuid AND currency = ${supplier.currency} AND cell = ${supplier.cell}`;
          expect(await owner.auditConservation()).toMatchObject({
            ok: false,
            reservation_mismatches: 1,
          });
        } else if (defect === "fractional supplier cell") {
          const fractionalCell = `${supplier.cell}.${"0".repeat(325)}1`;
          await db`UPDATE public.billing_holds SET supplier_holds = jsonb_set(supplier_holds, '{0,cell}', ${fractionalCell}::text::jsonb)
          WHERE request_id = ${request}::uuid`;
          expect(await owner.auditConservation()).toMatchObject({
            ok: false,
            reservation_mismatches: 1,
          });
        } else if (defect === "null supplier attempt") {
          await db`UPDATE public.billing_holds SET supplier_holds = '[null]'::jsonb || supplier_holds
            WHERE request_id = ${request}::uuid`;
        } else {
          await db`UPDATE public.billing_holds SET supplier_holds = jsonb_set(supplier_holds, '{0,cell}', to_jsonb(${(supplier.cell + 1) % 16}::int))
          WHERE request_id = ${request}::uuid`;
        }
        const sharedPeer = defect === "null supplier attempt" ? await reserve() : null;
        const independent =
          defect === "null supplier attempt"
            ? await reserve({}, { account_id: altSupplierAccountId, channel_id: altChannelId })
            : null;
        const [rejected, peerRejected, accepted] = await Promise.all([
          engine.commitTerminal(terminal),
          sharedPeer
            ? engine.commitTerminal({
                ...terminal,
                request_id: sharedPeer.request_id,
                selected_attempt_id: sharedPeer.attempt_id,
              })
            : null,
          independent
            ? engine.commitTerminal({
                ...terminal,
                request_id: independent.request_id,
                selected_attempt_id: independent.attempt_id,
                channel_id: altChannelId,
              })
            : null,
        ]);
        expect(rejected).toMatchObject({
          ok: false,
          code: "invalid_state",
        });
        if (sharedPeer) {
          expect(peerRejected).toMatchObject({
            ok: false,
            code: "invalid_state",
          });
        }
        if (independent) {
          expect(accepted).toMatchObject({
            ok: true,
            customer_atoms: "20",
            supplier_cost_atoms: "10",
          });
        }
        const [pending] = await db`SELECT h.state, h.wallet_lease_id, h.supplier_lease_id,
        (SELECT count(*)::int FROM public.billing_charges WHERE request_id = h.request_id) AS charges
        FROM public.billing_holds h WHERE h.request_id = ${request}::uuid`;
        expect(pending).toEqual({
          state: "HELD",
          wallet_lease_id: walletLeaseId,
          supplier_lease_id: supplierLeaseId,
          charges: 0,
        });

        if (defect === "wallet lot") {
          await db`UPDATE public.wallet_lots SET reserved_atoms = ${wallet.reserved_atoms}::numeric, available_atoms = available_atoms - 1
          WHERE id = ${wallet.lot_id}::uuid`;
        } else if (defect === "supplier cell") {
          await db`UPDATE public.supplier_cells SET reserved_atoms = ${supplier.reserved_atoms}::numeric
          WHERE account_id = ${supplier.account_id}::uuid AND currency = ${supplier.currency} AND cell = ${supplier.cell}`;
        } else if (defect === "shared supplier cell" || defect === "direct supplier peer") {
          await db`UPDATE public.supplier_cells SET reserved_atoms = reserved_atoms + 1
            WHERE account_id = ${supplier.account_id}::uuid AND currency = ${supplier.currency} AND cell = ${supplier.cell}`;
        } else if (defect === "null supplier attempt") {
          await db`UPDATE public.billing_holds SET supplier_holds = supplier_holds - 0
            WHERE request_id = ${request}::uuid`;
        } else {
          await db`UPDATE public.billing_holds SET supplier_holds = jsonb_set(supplier_holds, '{0,cell}', to_jsonb(${supplier.cell}::int))
          WHERE request_id = ${request}::uuid`;
        }
        expect(await owner.auditConservation()).toMatchObject({ ok: true });
        const result = await engine.commitTerminal(terminal);
        expect(result).toMatchObject({
          ok: true,
          customer_atoms: "20",
          supplier_cost_atoms: "10",
          replayed: false,
        });
        if (sharedPeer) {
          expect(
            await engine.commitTerminal({
              ...terminal,
              request_id: sharedPeer.request_id,
              selected_attempt_id: sharedPeer.attempt_id,
            }),
          ).toMatchObject({
            ok: true,
            customer_atoms: "20",
            supplier_cost_atoms: "10",
            replayed: false,
          });
        }
        if (!result.ok) throw new Error(result.message);
        expect(await worker.commitTerminal(terminal)).toEqual({ ...result, replayed: true });
        expect(await worker.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
      },
    ),
);

test.each(["single allocation", "split allocation"] as const)(
  "symptom: an integral decimal supplier cell forces %s settlement to detach its leases",
  (shape) =>
    withLeasedSettlement(
      "11",
      "9",
      async ({ db, owner, terminal, walletLeaseId, supplierLeaseId }) => {
        if (shape === "split allocation") {
          await db`UPDATE public.wallet_leases SET lot_allocations = jsonb_build_array(
          jsonb_set(lot_allocations->0, '{amount_atoms}', '"11"'::jsonb),
          jsonb_set(lot_allocations->0, '{amount_atoms}', to_jsonb((remaining_atoms - 11)::text)))
          WHERE id = ${walletLeaseId}::uuid`;
        }
        await db`UPDATE public.billing_holds SET supplier_holds = jsonb_set(supplier_holds, '{0,cell}',
        ((supplier_holds->0->>'cell') || '.0')::jsonb) WHERE request_id = ${terminal.request_id}::uuid`;
        expect(await owner.auditConservation()).toMatchObject({ ok: true });
        const [before] = await db<{ wallet_remaining: string; supplier_remaining: string }[]>`
        SELECT w.remaining_atoms::text AS wallet_remaining, s.remaining_atoms::text AS supplier_remaining
        FROM public.wallet_leases w CROSS JOIN public.supplier_leases s
        WHERE w.id = ${walletLeaseId}::uuid AND s.id = ${supplierLeaseId}::uuid`;
        if (!before) throw new Error("Expected the original lease remainders");
        expect(await owner.commitTerminal(terminal)).toMatchObject({
          ok: true,
          customer_atoms: "20",
          supplier_cost_atoms: "10",
        });
        const [deferred] = await db`SELECT h.wallet_lease_id, h.supplier_lease_id,
        s.remaining_atoms::text AS supplier_remaining, w.remaining_atoms::text AS wallet_remaining
        FROM public.billing_holds h
        LEFT JOIN public.wallet_leases w ON w.id = h.wallet_lease_id
        LEFT JOIN public.supplier_leases s ON s.id = h.supplier_lease_id
        WHERE h.request_id = ${terminal.request_id}::uuid`;
        expect(deferred).toEqual({
          wallet_lease_id: walletLeaseId,
          supplier_lease_id: supplierLeaseId,
          supplier_remaining: String(BigInt(before.supplier_remaining) - 10n),
          wallet_remaining: String(BigInt(before.wallet_remaining) - 20n),
        });
        expect(await owner.auditConservation()).toMatchObject({ ok: true });
      },
    ),
);

test.each(["expiry", "mark unknown"] as const)(
  "symptom: lease %s turns a fractional supplier cell into a backed direct claim",
  (action) =>
    withLeasedSettlement(
      "11",
      "9",
      async ({ db, worker, terminal, supplierLeaseId, supplierAccountId }) => {
        const requestId = terminal.request_id;
        const [lease] = await db<
          { cell: number }[]
        >`SELECT cell FROM public.supplier_leases WHERE id = ${supplierLeaseId}::uuid`;
        if (!lease) throw new Error("Expected the original supplier lease");
        const writeCell = (value: string) => db`UPDATE public.billing_holds
        SET supplier_holds = jsonb_set(supplier_holds, '{0,cell}', ${value}::text::jsonb)
        WHERE request_id = ${requestId}::uuid`;
        const linkedFunds =
          () => db`SELECT h.state AS hold_state, h.supplier_lease_id, s.state, s.remaining_atoms::text
        FROM public.billing_holds h CROSS JOIN public.supplier_leases s
        WHERE h.request_id = ${requestId}::uuid AND s.id = ${supplierLeaseId}::uuid`;
        await writeCell(`${lease.cell}.${"0".repeat(325)}1`);
        expect(await worker.auditConservation()).toMatchObject({
          ok: false,
          reservation_mismatches: 1,
        });
        const original = await linkedFunds();
        const balance = await worker.getSupplierBalance(supplierAccountId, "USD");
        if (action === "expiry") {
          await db`UPDATE public.supplier_leases SET expires_at = clock_timestamp() - interval '1 second'
          WHERE id = ${supplierLeaseId}::uuid`;
          expect(await worker.sweepExpiredLeases()).toBe(0);
        } else {
          await expect(worker.markUnknown(requestId)).rejects.toThrow("cannot back hold");
        }
        expect(await linkedFunds()).toEqual(original);
        expect(await worker.getSupplierBalance(supplierAccountId, "USD")).toEqual(balance);
        await writeCell(`${lease.cell}.0`);
        if (action === "expiry") {
          expect(await worker.sweepExpiredLeases()).toBe(1);
        } else {
          expect(await worker.markUnknown(requestId)).toBe(true);
        }
        const [detached] = await linkedFunds();
        expect(detached).toMatchObject({
          supplier_lease_id: null,
          hold_state: action === "expiry" ? "HELD" : "UNKNOWN",
          state: action === "expiry" ? "CLOSED" : "ACTIVE",
        });
        expect(await worker.auditConservation()).toMatchObject({ ok: true });
      },
    ),
);

test.each(["wallet", "supplier"] as const)(
  "symptom: an active %s lease settles a hold exceeding its remainder by borrowing deferred spend",
  (side) =>
    withLeasedSettlement(
      "11",
      "9",
      async ({ db, owner, worker, terminal, walletLeaseId, supplierLeaseId, reserve }) => {
        const prior = await reserve();
        expect(
          await owner.commitTerminal({
            ...terminal,
            request_id: prior.request_id,
            selected_attempt_id: prior.attempt_id,
          }),
        ).toMatchObject({ ok: true, customer_atoms: "20", supplier_cost_atoms: "10" });
        const leaseId = side === "wallet" ? walletLeaseId : supplierLeaseId;
        const table = side === "wallet" ? db`public.wallet_leases` : db`public.supplier_leases`;
        const [original] = await db<{ remaining_atoms: string; spent_atoms: string }[]>`
      SELECT remaining_atoms::text, spent_atoms::text FROM ${table} WHERE id = ${leaseId}::uuid`;
        expect(original?.spent_atoms).toBe(side === "wallet" ? "20" : "10");
        if (!original) throw new Error("Expected a previously spent lease");
        const reduced = side === "wallet" ? 199n : 99n;
        const returned = (BigInt(original.remaining_atoms) - reduced).toString();
        const changeRemainder = (remaining: string, release: string) =>
          db.begin(async (tx) => {
            if (side === "wallet") {
              const [scope] = await tx<{ wallet_id: string; lot_id: string }[]>`
          UPDATE public.wallet_leases
          SET remaining_atoms = ${remaining}::numeric, lot_allocations = jsonb_set(lot_allocations, '{0,amount_atoms}', to_jsonb(${remaining}::text))
          WHERE id = ${walletLeaseId}::uuid RETURNING wallet_id, lot_allocations->0->>'lot_id' AS lot_id`;
              await tx`UPDATE public.wallets SET available_atoms = available_atoms + ${release}::numeric,
          reserved_atoms = reserved_atoms - ${release}::numeric WHERE id = ${scope!.wallet_id}::uuid`;
              await tx`UPDATE public.wallet_lots SET available_atoms = available_atoms + ${release}::numeric,
          reserved_atoms = reserved_atoms - ${release}::numeric WHERE id = ${scope!.lot_id}::uuid`;
            } else {
              await tx`WITH scope AS (
          UPDATE public.supplier_leases SET remaining_atoms = ${remaining}::numeric WHERE id = ${supplierLeaseId}::uuid
          RETURNING account_id, currency, cell
        ) UPDATE public.supplier_cells c SET reserved_atoms = reserved_atoms - ${release}::numeric
          FROM scope s WHERE (c.account_id, c.currency, c.cell) = (s.account_id, s.currency, s.cell)`;
            }
          });
        await changeRemainder(reduced.toString(), returned);
        expect(await worker.auditConservation()).toMatchObject({
          ok: false,
          reservation_mismatches: 1,
        });
        expect(await owner.commitTerminal(terminal)).toMatchObject({
          ok: false,
          code: "invalid_state",
        });
        const [retained] =
          await db`SELECT remaining_atoms::text, spent_atoms::text FROM ${table} WHERE id = ${leaseId}::uuid`;
        expect(retained).toEqual({
          remaining_atoms: reduced.toString(),
          spent_atoms: original.spent_atoms,
        });
        await changeRemainder(original.remaining_atoms, (-BigInt(returned)).toString());
        expect(await owner.commitTerminal(terminal)).toMatchObject({
          ok: true,
          customer_atoms: "20",
          supplier_cost_atoms: "10",
        });
        expect(await worker.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
      },
    ),
);

test("funding validation migration preserves live holds and previously deferred charges", () =>
  withLeasedSettlement(
    "11",
    "9",
    async ({ db, owner, worker, terminal, walletLeaseId, supplierLeaseId, reserve }) => {
      const prior = await reserve();
      const previous = await owner.commitTerminal({
        ...terminal,
        request_id: prior.request_id,
        selected_attempt_id: prior.attempt_id,
      });
      expect(previous).toMatchObject({ ok: true, customer_atoms: "20", supplier_cost_atoms: "10" });
      const before =
        () => db`SELECT w.remaining_atoms::text AS wallet_remaining, w.spent_atoms::text AS wallet_spent,
      s.remaining_atoms::text AS supplier_remaining, s.spent_atoms::text AS supplier_spent
      FROM public.wallet_leases w CROSS JOIN public.supplier_leases s
      WHERE w.id = ${walletLeaseId}::uuid AND s.id = ${supplierLeaseId}::uuid`;
      const [balances] = await before();
      expect(balances).toMatchObject({ wallet_spent: "20", supplier_spent: "10" });
      await migrate(db);
      expect(await before()).toEqual([balances]);
      const charged = await owner.commitTerminal(terminal);
      expect(charged).toMatchObject({
        ok: true,
        customer_atoms: "20",
        supplier_cost_atoms: "10",
        replayed: false,
      });
      if (!charged.ok) throw new Error(charged.message);
      expect(await worker.commitTerminal(terminal)).toEqual({ ...charged, replayed: true });
      expect(await owner.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    },
    (db) => migrateGatewayThrough(db, 2026120504),
  ));

test("symptom: fast settlement uses a wallet lease expiring while waiting for its supplier lease", () =>
  withLeasedSettlement(
    "11",
    "9",
    async ({ db, owner, worker, terminal, walletLeaseId, supplierLeaseId }) => {
      const [lease] = await db<{ expires_at: Date }[]>`UPDATE public.wallet_leases
      SET expires_at = clock_timestamp() + interval '2 seconds' WHERE id = ${walletLeaseId}::uuid RETURNING expires_at`;
      if (!lease) throw new Error("Expected a wallet lease");
      let settlement: ReturnType<typeof owner.commitTerminal> | undefined;
      try {
        await db.begin(async (tx) => {
          const [blocker] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid
          FROM public.supplier_leases WHERE id = ${supplierLeaseId}::uuid FOR NO KEY UPDATE`;
          if (!blocker) throw new Error("Expected the supplier lease lock");
          settlement = owner.commitTerminal(terminal);
          void settlement.catch(() => undefined);
          const deadline = performance.now() + 1500;
          while (performance.now() < deadline) {
            const [blocked] = await db`SELECT pid FROM pg_stat_activity
            WHERE datname = current_database() AND ${blocker.pid}=ANY(pg_blocking_pids(pid))
            AND query LIKE '%public.commit_leased_batch%'`;
            if (blocked) {
              const [timing] =
                await tx`SELECT clock_timestamp() < ${lease.expires_at} AS still_valid`;
              expect(timing).toEqual({ still_valid: true });
              await tx`SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM (${lease.expires_at}::timestamptz - clock_timestamp()))) + 0.02)`;
              return;
            }
            await Bun.sleep(10);
          }
          throw new Error("Fast settlement did not wait for the supplier lease");
        });
      } finally {
        await expect(settlement).resolves.toMatchObject({
          ok: true,
          customer_atoms: "20",
          supplier_cost_atoms: "10",
        });
      }
      const [hold] = await db`SELECT h.wallet_lease_id, h.supplier_lease_id, l.spent_atoms::text
      FROM public.billing_holds h CROSS JOIN public.wallet_leases l
      WHERE h.request_id = ${terminal.request_id}::uuid AND l.id = ${walletLeaseId}::uuid`;
      expect(hold).toEqual({ wallet_lease_id: null, supplier_lease_id: null, spent_atoms: "0" });
      expect(await worker.sweepExpiredLeases()).toBe(1);
      expect(await worker.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    },
  ));

test.each(["single allocation", "split allocation", "direct"] as const)(
  "symptom: %s settlement keeps the admission discount after the terminal explicitly removes it",
  (path) =>
    withLeasedSettlement(
      "11",
      "9",
      async ({ db, owner, worker, terminal, walletLeaseId, reserve }) => {
        if (path === "split allocation") {
          await db`UPDATE public.wallet_leases SET lot_allocations = jsonb_build_array(
        jsonb_set(lot_allocations->0, '{amount_atoms}', '"11"'::jsonb),
        jsonb_set(lot_allocations->0, '{amount_atoms}', to_jsonb((remaining_atoms - 11)::text)))
        WHERE id = ${walletLeaseId}::uuid`;
        }
        const ledger = path === "direct" ? worker : owner;
        for (const clear of [true, false]) {
          const { request_id, attempt_id } = await reserve({
            discount_numerator: "3",
            discount_denominator: "4",
          });
          const result = await ledger.commitTerminal({
            ...terminal,
            request_id,
            selected_attempt_id: attempt_id,
            ...(clear ? { discount_numerator: null, discount_denominator: null } : {}),
          });
          expect(result).toMatchObject({
            ok: true,
            customer_atoms: "20",
            supplier_cost_atoms: "10",
          });
          const [charge] = await db`SELECT discount_numerator::text, discount_denominator::text
        FROM public.billing_charges WHERE request_id = ${request_id}::uuid`;
          expect(charge).toEqual({
            discount_numerator: clear ? null : "3",
            discount_denominator: clear ? null : "4",
          });
        }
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
