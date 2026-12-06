import { expect, test } from "bun:test";
import { createCatalogRepository, createLedgerEngine } from "@gateway/ledger";
import {
  acquireChatHold,
  makeChatCommit,
  seedFixture,
  warmChatLeases,
  withLedgerDb,
} from "./ledger-fixture.ts";

test.each(
  (["duplicate allocation", "different currency"] as const).flatMap((defect) =>
    (["leased settlement", "direct settlement", "mark unknown", "close expired"] as const).map(
      (action) => [defect, action] as const,
    ),
  ),
)("property: %s in a wallet lease claim is ignored by %s", (defect, action) =>
  withLedgerDb(async (db) => {
    const fixture = await seedFixture(db);
    const accountId = fixture.billingAccount.id;
    const nodeId = crypto.randomUUID();
    const leased = createLedgerEngine(db, {
      nodeId,
      leaseTtlMs: 60_000,
      leaseIdleReleaseMs: 60_000,
    });
    const worker = createLedgerEngine(db, { enableLeases: false });
    try {
      await leased.creditWallet({
        billing_account_id: accountId,
        currency: "PTS",
        external_ref: "wallet-claim-metadata-test",
        amount_atoms: "100000",
        kind: "CASH",
      });
      const expires = new Date(Date.now() + 60_000).toISOString();
      await warmChatLeases(leased, fixture, accountId, expires);
      const { res, requestId, attemptId } = await acquireChatHold(
        leased,
        fixture,
        accountId,
        expires,
        {
          customer_atoms: "200",
          supplier_atoms: "100",
        },
      );
      expect(res.ok).toBe(true);
      const [lease] = await db<{ id: string; wallet_id: string }[]>`
        SELECT id::text, wallet_id::text FROM public.wallet_leases
        WHERE node_id = ${nodeId} AND state = 'ACTIVE'`;
      if (!lease) throw new Error("Expected an active wallet lease");
      expect(await worker.auditConservation()).toMatchObject({ ok: true });

      if (defect === "duplicate allocation") {
        await db`UPDATE public.billing_holds SET lot_allocations = (
          SELECT jsonb_build_array(lot_allocations->0) FROM public.wallet_leases WHERE id = ${lease.id}::uuid
        ) WHERE request_id = ${requestId}::uuid`;
      } else {
        await db`UPDATE public.wallet_leases SET currency = 'USD' WHERE id = ${lease.id}::uuid`;
      }
      if (action === "close expired") {
        await db`UPDATE public.wallet_leases SET expires_at = now() - interval '1 second' WHERE id = ${lease.id}::uuid`;
      }
      expect(await worker.auditConservation()).toMatchObject({
        ok: false,
        reservation_mismatches: 1,
      });
      const walletBalance = () => db`
        SELECT available_atoms::text, reserved_atoms::text, spent_atoms::text
        FROM public.wallets WHERE id = ${lease.wallet_id}::uuid`;
      const before = await walletBalance();
      const commit = makeChatCommit(fixture, requestId, attemptId, accountId, "11", "9");
      const engine = action === "direct settlement" ? worker : leased;
      if (action === "close expired") {
        expect(await worker.sweepExpiredLeases()).toBe(0);
      } else if (action === "mark unknown") {
        await expect(leased.markUnknown(requestId)).rejects.toThrow("Wallet lease");
      } else {
        expect(await engine.commitTerminal(commit)).toMatchObject({
          ok: false,
          code: "invalid_state",
        });
      }
      expect(await walletBalance()).toEqual(before);
      expect(
        await db`
        SELECT h.state, h.wallet_lease_id::text, l.state AS lease_state
        FROM public.billing_holds h JOIN public.wallet_leases l ON l.id = h.wallet_lease_id
        WHERE h.request_id = ${requestId}::uuid
      `,
      ).toEqual([{ state: "HELD", wallet_lease_id: lease.id, lease_state: "ACTIVE" }]);

      if (defect === "duplicate allocation") {
        await db`UPDATE public.billing_holds SET lot_allocations = '[]'::jsonb WHERE request_id = ${requestId}::uuid`;
      } else {
        await db`UPDATE public.wallet_leases SET currency = 'PTS' WHERE id = ${lease.id}::uuid`;
      }
      if (action === "close expired") {
        expect(await worker.sweepExpiredLeases()).toBe(1);
        expect(await worker.releaseHold(requestId)).toBe(true);
      } else if (action === "mark unknown") {
        expect(await leased.markUnknown(requestId)).toBe(true);
        expect(await worker.releaseHold(requestId)).toBe(true);
      } else {
        expect(await engine.commitTerminal(commit)).toMatchObject({ ok: true });
      }
      expect(await worker.auditConservation()).toMatchObject({ ok: true });
    } finally {
      await Promise.all([leased.drain(), worker.drain()]);
    }
  }),
);

test.each(
  (["second-lease", "direct-hold"] as const).flatMap((peerKind) =>
    (
      [
        "single allocation",
        "split allocation",
        "direct",
        "markUnknown",
        "releaseHold",
        "closeExpired",
        "closeIdle",
      ] as const
    ).map((action) => [peerKind, action] as const),
  ),
)(
  "symptom: %s shared underfunded wallet lot permits %s to strip peer coverage",
  (peerKind, action) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const nodeId = crypto.randomUUID();
      const leased = createLedgerEngine(db, {
        nodeId,
        leaseIdleReleaseMs: 60_000,
        leaseTtlMs: 60_000,
      });
      const worker = createLedgerEngine(db, { enableLeases: false });
      try {
        const credited = await leased.creditWallet({
          billing_account_id: f.billingAccount.id,
          currency: "PTS",
          external_ref: `shared-wallet-lot-${peerKind}-${action}`,
          amount_atoms: "100000",
          kind: "CASH",
        });
        const expires = new Date(Date.now() + 60_000).toISOString();
        await warmChatLeases(leased, f, f.billingAccount.id, expires);

        const targetHold =
          action === "closeIdle"
            ? null
            : await acquireChatHold(leased, f, f.billingAccount.id, expires, {
                customer_atoms: "200",
                supplier_atoms: "100",
              });
        if (targetHold) expect(targetHold.res.ok).toBe(true);

        const [lease] = await db<{ id: string; wallet_id: string; remaining_atoms: string }[]>`
          SELECT id::text, wallet_id::text, remaining_atoms::text
          FROM public.wallet_leases
          WHERE node_id = ${nodeId} AND state = 'ACTIVE'`;
        if (!lease) throw new Error("Expected active wallet lease");

        if (action === "split allocation") {
          await db`UPDATE public.wallet_leases
            SET lot_allocations = jsonb_build_array(
              jsonb_set(lot_allocations->0, '{amount_atoms}', '"100"'::jsonb),
              jsonb_set(lot_allocations->0, '{amount_atoms}', to_jsonb((remaining_atoms - 100)::text)))
            WHERE id = ${lease.id}::uuid`;
        }

        const peerLeaseId = crypto.randomUUID();
        let directPeerRequestId: string | null = null;
        if (peerKind === "second-lease") {
          await db.begin(async (tx) => {
            await tx`INSERT INTO public.wallet_leases (id, node_id, wallet_id, currency, expires_at, remaining_atoms, lot_allocations)
              VALUES (${peerLeaseId}::uuid, 'peer-node', ${lease.wallet_id}::uuid, 'PTS', now() + interval '5 minutes', 80,
                jsonb_build_array(jsonb_build_object('lot_id', ${credited.lot_id}::text, 'amount_atoms', '80', 'expires_at_ms', null)))`;
            await tx`UPDATE public.wallet_lots
              SET available_atoms = available_atoms - 79, reserved_atoms = reserved_atoms + 79
              WHERE id = ${credited.lot_id}::uuid`;
            await tx`UPDATE public.wallets
              SET available_atoms = available_atoms - 79, reserved_atoms = reserved_atoms + 79
              WHERE id = ${lease.wallet_id}::uuid`;
          });
        } else {
          const direct = await acquireChatHold(worker, f, f.billingAccount.id, expires, {
            customer_atoms: "80",
            supplier_atoms: "20",
            idempotency_key: `direct-peer-${action}`,
          });
          expect(direct.res.ok).toBe(true);
          directPeerRequestId = direct.requestId;
          await db.begin(async (tx) => {
            await tx`UPDATE public.wallet_lots
              SET available_atoms = available_atoms + 1, reserved_atoms = reserved_atoms - 1
              WHERE id = ${credited.lot_id}::uuid`;
            await tx`UPDATE public.wallets
              SET available_atoms = available_atoms + 1, reserved_atoms = reserved_atoms - 1
              WHERE id = ${lease.wallet_id}::uuid`;
          });
        }

        expect(await worker.auditConservation()).toMatchObject({ ok: false });

        if (
          action === "single allocation" ||
          action === "split allocation" ||
          action === "direct"
        ) {
          const engine = action === "direct" ? worker : leased;
          const commit = makeChatCommit(
            f,
            targetHold!.requestId,
            targetHold!.attemptId,
            f.billingAccount.id,
            "11",
            "9",
          );
          expect(await engine.commitTerminal(commit)).toMatchObject({
            ok: false,
            code: "invalid_state",
          });
          const [stillHeld] = await db<{ state: string; wallet_lease_id: string | null }[]>`
            SELECT state, wallet_lease_id::text FROM public.billing_holds
            WHERE request_id = ${targetHold!.requestId}::uuid`;
          expect(stillHeld).toEqual({ state: "HELD", wallet_lease_id: lease.id });
        } else if (action === "markUnknown") {
          await expect(leased.markUnknown(targetHold!.requestId)).rejects.toThrow("Wallet lease");
          const [stillHeld] = await db<{ state: string; wallet_lease_id: string | null }[]>`
            SELECT state, wallet_lease_id::text FROM public.billing_holds
            WHERE request_id = ${targetHold!.requestId}::uuid`;
          expect(stillHeld).toEqual({ state: "HELD", wallet_lease_id: lease.id });
        } else if (action === "releaseHold") {
          await expect(leased.releaseHold(targetHold!.requestId)).rejects.toThrow("Wallet lease");
          const [stillHeld] = await db<{ state: string; wallet_lease_id: string | null }[]>`
            SELECT state, wallet_lease_id::text FROM public.billing_holds
            WHERE request_id = ${targetHold!.requestId}::uuid`;
          expect(stillHeld).toEqual({ state: "HELD", wallet_lease_id: lease.id });
        } else if (action === "closeExpired") {
          await db`UPDATE public.wallet_leases SET expires_at = now() - interval '1 second'
            WHERE id = ${lease.id}::uuid`;
          expect(await worker.sweepExpiredLeases()).toBe(0);
          const [stillActive] = await db<{ state: string }[]>`
            SELECT state FROM public.wallet_leases WHERE id = ${lease.id}::uuid`;
          expect(stillActive).toEqual({ state: "ACTIVE" });
        } else {
          await leased.releaseIdleLeases();
          const [stillActive] = await db<{ state: string }[]>`
            SELECT state FROM public.wallet_leases WHERE id = ${lease.id}::uuid`;
          expect(stillActive).toEqual({ state: "ACTIVE" });
        }

        await db.begin(async (tx) => {
          await tx`UPDATE public.wallet_lots
            SET available_atoms = available_atoms - 1, reserved_atoms = reserved_atoms + 1
            WHERE id = ${credited.lot_id}::uuid`;
          await tx`UPDATE public.wallets
            SET available_atoms = available_atoms - 1, reserved_atoms = reserved_atoms + 1
            WHERE id = ${lease.wallet_id}::uuid`;
        });
        expect(await worker.auditConservation()).toMatchObject({ ok: true });

        if (
          action === "single allocation" ||
          action === "split allocation" ||
          action === "direct"
        ) {
          const engine = action === "direct" ? worker : leased;
          const commit = makeChatCommit(
            f,
            targetHold!.requestId,
            targetHold!.attemptId,
            f.billingAccount.id,
            "11",
            "9",
          );
          expect(await engine.commitTerminal(commit)).toMatchObject({
            ok: true,
            customer_atoms: "20",
            supplier_cost_atoms: "10",
          });
        } else if (action === "markUnknown") {
          expect(await leased.markUnknown(targetHold!.requestId)).toBe(true);
          expect(await worker.releaseHold(targetHold!.requestId)).toBe(true);
        } else if (action === "releaseHold") {
          expect(await leased.releaseHold(targetHold!.requestId)).toBe(true);
        } else if (action === "closeExpired") {
          expect(await worker.sweepExpiredLeases()).toBe(1);
          expect(await worker.releaseHold(targetHold!.requestId)).toBe(true);
        } else {
          await leased.releaseIdleLeases();
          const [closed] = await db<{ state: string }[]>`
            SELECT state FROM public.wallet_leases WHERE id = ${lease.id}::uuid`;
          expect(closed).toEqual({ state: "CLOSED" });
        }
        if (directPeerRequestId) {
          expect(await worker.releaseHold(directPeerRequestId)).toBe(true);
        }
        expect(await worker.auditConservation()).toMatchObject({ ok: true });
      } finally {
        await Promise.all([leased.drain(), worker.drain()]);
      }
    }),
);

test.each(["release", "settle"] as const)(
  "symptom: direct %s consumes shared credit_reserved_atoms and strips a peer credit hold",
  (action) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: `shared-credit-${action}`,
        amount_atoms: "20",
        kind: "CASH",
      });
      await f.ledger.configureWalletCredit({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        expected_version: "0",
        credit_limit_atoms: "200",
      });
      const expires = new Date(Date.now() + 60_000).toISOString();
      const first = await acquireChatHold(f.ledger, f, f.billingAccount.id, expires, {
        customer_atoms: "60",
        supplier_atoms: "10",
      });
      expect(first.res.ok).toBe(true);
      const secondCash = await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: `shared-credit-topup-${action}`,
        amount_atoms: "60",
        kind: "CASH",
      });
      const second = await acquireChatHold(f.ledger, f, f.billingAccount.id, expires, {
        customer_atoms: "60",
        supplier_atoms: "10",
      });
      expect(second.res.ok).toBe(true);
      await db.begin(async (tx) => {
        await tx`UPDATE public.billing_holds
          SET credit_atoms = 50,
            lot_allocations = jsonb_build_array(jsonb_build_object('lot_id', ${secondCash.lot_id}::text, 'amount_atoms', '10'))
          WHERE request_id = ${second.requestId}::uuid`;
        await tx`UPDATE public.wallet_lots
          SET available_atoms = available_atoms + 50, reserved_atoms = reserved_atoms - 50
          WHERE id = ${secondCash.lot_id}::uuid`;
        await tx`UPDATE public.wallets
          SET available_atoms = available_atoms + 50, reserved_atoms = reserved_atoms - 50,
            credit_reserved_atoms = credit_reserved_atoms + 50
          WHERE billing_account_id = ${f.billingAccount.id}::uuid AND currency = 'PTS'`;
      });
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });

      const [wallet] = await db<{ id: string; credit_reserved_atoms: string }[]>`
        SELECT id::text, credit_reserved_atoms::text FROM public.wallets
        WHERE billing_account_id = ${f.billingAccount.id}::uuid AND currency = 'PTS'`;
      expect(wallet?.credit_reserved_atoms).toBe("90");

      await db`UPDATE public.wallets SET credit_reserved_atoms = 89 WHERE id = ${wallet!.id}::uuid`;
      expect(await f.ledger.auditConservation()).toMatchObject({
        ok: false,
        reservation_mismatches: 1,
      });

      if (action === "release") {
        await expect(f.ledger.releaseHold(first.requestId)).rejects.toThrow("Wallet funding");
      } else {
        expect(
          await f.ledger.commitTerminal(
            makeChatCommit(f, first.requestId, first.attemptId, f.billingAccount.id, "11", "9"),
          ),
        ).toMatchObject({ ok: false, code: "invalid_state" });
      }
      const [stillHeld] = await db<{ state: string }[]>`
        SELECT state FROM public.billing_holds WHERE request_id = ${first.requestId}::uuid`;
      expect(stillHeld).toEqual({ state: "HELD" });

      await db`UPDATE public.wallets SET credit_reserved_atoms = 90 WHERE id = ${wallet!.id}::uuid`;
      if (action === "release") {
        expect(await f.ledger.releaseHold(first.requestId)).toBe(true);
      } else {
        expect(
          await f.ledger.commitTerminal(
            makeChatCommit(f, first.requestId, first.attemptId, f.billingAccount.id, "11", "9"),
          ),
        ).toMatchObject({ ok: true, customer_atoms: "20" });
      }
      expect(await f.ledger.releaseHold(second.requestId)).toBe(true);
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    }),
);

test.each(["missing-lot", "foreign-lot"] as const)(
  "symptom: flushing active wallet lease spend silently drops or debits a %s",
  (defect) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const foreign = await createCatalogRepository(db).upsertBillingAccount({
        name: "Foreign spend lot owner",
        currency: "PTS",
        rpm: 10000,
        tpm: 10000000,
        concurrency: 1000,
      });
      const leased = createLedgerEngine(db, { leaseIdleReleaseMs: 60_000, leaseTtlMs: 60_000 });
      try {
        await leased.creditWallet({
          billing_account_id: f.billingAccount.id,
          currency: "PTS",
          external_ref: `flush-spend-${defect}`,
          amount_atoms: "100000",
          kind: "CASH",
        });
        const foreignCredit = await leased.creditWallet({
          billing_account_id: foreign.id,
          currency: "PTS",
          external_ref: `flush-spend-foreign-${defect}`,
          amount_atoms: "1000",
          kind: "CASH",
        });
        const expires = new Date(Date.now() + 60_000).toISOString();
        await warmChatLeases(leased, f, f.billingAccount.id, expires);
        const hold = await acquireChatHold(leased, f, f.billingAccount.id, expires);
        expect(hold.res.ok).toBe(true);
        expect(
          await leased.commitTerminal(
            makeChatCommit(f, hold.requestId, hold.attemptId, f.billingAccount.id, "11", "9"),
          ),
        ).toMatchObject({ ok: true, customer_atoms: "20" });

        const [lease] = await db<{ id: string; spent_lot_id: string | null }[]>`
          SELECT id::text, spent_lot_id::text FROM public.wallet_leases
          WHERE state = 'ACTIVE' AND spent_atoms = 20`;
        if (!lease?.spent_lot_id) throw new Error("Expected active lease with deferred spend");

        const badLotId = defect === "missing-lot" ? crypto.randomUUID() : foreignCredit.lot_id;
        if (defect === "foreign-lot") {
          await db`UPDATE public.wallet_lots
            SET available_atoms = available_atoms - 20, reserved_atoms = reserved_atoms + 20
            WHERE id = ${foreignCredit.lot_id}::uuid`;
        }
        await db`UPDATE public.wallet_leases SET spent_lot_id = ${badLotId}::uuid
          WHERE id = ${lease.id}::uuid`;

        await expect(
          leased.adjustWallet({
            billing_account_id: f.billingAccount.id,
            currency: "PTS",
            external_ref: `adjust-flush-${defect}`,
            delta_atoms: "-10",
            reason: "trigger lease spend flush",
          }),
        ).rejects.toThrow("Wallet lease");

        const [unchangedLease] = await db<{ spent_atoms: string; spent_lot_id: string | null }[]>`
          SELECT spent_atoms::text, spent_lot_id::text FROM public.wallet_leases
          WHERE id = ${lease.id}::uuid`;
        expect(unchangedLease).toEqual({ spent_atoms: "20", spent_lot_id: badLotId });
        if (defect === "foreign-lot") {
          const [foreignLot] = await db<{ reserved_atoms: string; spent_atoms: string }[]>`
            SELECT reserved_atoms::text, spent_atoms::text FROM public.wallet_lots
            WHERE id = ${foreignCredit.lot_id}::uuid`;
          expect(foreignLot).toEqual({ reserved_atoms: "20", spent_atoms: "0" });
        }
      } finally {
        await leased.drain();
      }
    }),
);

test("symptom: markUnknown detaches a wallet lease whose lot reserve is short of remaining plus deferred spend", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const leased = createLedgerEngine(db, { leaseIdleReleaseMs: 60_000, leaseTtlMs: 60_000 });
    try {
      await leased.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "mark-unknown-spent-shortfall",
        amount_atoms: "100000",
        kind: "CASH",
      });
      const expires = new Date(Date.now() + 60_000).toISOString();
      await warmChatLeases(leased, f, f.billingAccount.id, expires);
      const settledHold = await acquireChatHold(leased, f, f.billingAccount.id, expires);
      const openHold = await acquireChatHold(leased, f, f.billingAccount.id, expires);
      expect(settledHold.res.ok && openHold.res.ok).toBe(true);
      expect(
        await leased.commitTerminal(
          makeChatCommit(
            f,
            settledHold.requestId,
            settledHold.attemptId,
            f.billingAccount.id,
            "11",
            "9",
          ),
        ),
      ).toMatchObject({ ok: true, customer_atoms: "20" });

      const [lease] = await db<{ id: string; spent_lot_id: string }[]>`
        SELECT id::text, spent_lot_id::text FROM public.wallet_leases
        WHERE state = 'ACTIVE' AND spent_atoms = 20`;
      if (!lease) throw new Error("Expected active wallet lease with spent_atoms=20");

      await db`UPDATE public.wallet_lots
        SET available_atoms = available_atoms + 1, reserved_atoms = reserved_atoms - 1
        WHERE id = ${lease.spent_lot_id}::uuid`;
      await expect(leased.markUnknown(openHold.requestId)).rejects.toThrow("Wallet lease");

      await db`UPDATE public.wallet_lots
        SET available_atoms = available_atoms - 1, reserved_atoms = reserved_atoms + 1
        WHERE id = ${lease.spent_lot_id}::uuid`;
      expect(await leased.markUnknown(openHold.requestId)).toBe(true);
      expect(await leased.releaseHold(openHold.requestId)).toBe(true);
      expect(await leased.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    } finally {
      await leased.drain();
    }
  }));
