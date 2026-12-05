import { expect, test } from "bun:test";
import { createCatalogRepository, createLedgerEngine } from "@gateway/ledger";
import {
  acquireChatHold,
  makeChatCommit,
  seedFixture,
  warmChatLeases,
  withLedgerDb,
} from "./ledger-fixture.ts";

test.each(["rounded-number", "short-allocation"] as const)(
  "symptom: releasing a hold with %s allocation leaves money reserved",
  (defect) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const held = defect === "rounded-number" ? 9007199254740993n : 15n;
      const amount = (held + 100n).toString();
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "claim-release-funding",
        amount_atoms: amount,
        kind: "CASH",
      });
      const { res, requestId } = await acquireChatHold(
        f.ledger,
        f,
        f.billingAccount.id,
        new Date(Date.now() + 60_000).toISOString(),
        { customer_atoms: held.toString(), supplier_atoms: "9" },
      );
      expect(res.ok).toBe(true);
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
      const corruptAmount =
        defect === "rounded-number"
          ? db`to_jsonb(held_atoms)`
          : db`to_jsonb((held_atoms - 1)::text)`;
      await db`UPDATE public.billing_holds
        SET lot_allocations = jsonb_set(lot_allocations, '{0,amount_atoms}', ${corruptAmount})
        WHERE request_id = ${requestId}::uuid`;

      await expect(f.ledger.releaseHold(requestId)).rejects.toThrow("Wallet funding");
      expect(await f.ledger.getWalletWithLots(f.billingAccount.id, "PTS")).toMatchObject({
        available_atoms: "100",
        reserved_atoms: held.toString(),
        lots: [{ available_atoms: "100", reserved_atoms: held.toString() }],
      });
      const [hold] =
        await db`SELECT state FROM public.billing_holds WHERE request_id = ${requestId}::uuid`;
      expect(hold).toEqual({ state: "HELD" });

      await db`UPDATE public.billing_holds
        SET lot_allocations = jsonb_set(lot_allocations, '{0,amount_atoms}', to_jsonb(held_atoms::text))
        WHERE request_id = ${requestId}::uuid`;
      expect(await f.ledger.releaseHold(requestId)).toBe(true);
      expect(await f.ledger.releaseHold(requestId)).toBe(true);
      expect(await f.ledger.getWalletWithLots(f.billingAccount.id, "PTS")).toMatchObject({
        available_atoms: amount,
        reserved_atoms: "0",
        lots: [{ available_atoms: amount, reserved_atoms: "0" }],
      });
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
    }),
);

test.each(["release", "settle", "settle with wallet lease"] as const)(
  "symptom: %s consumes a reservation owned by a different wallet",
  (action) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const ledger = createLedgerEngine(db, { enableLeases: false, batchWindowMs: 15 });
      try {
        const foreign = await createCatalogRepository(db).upsertBillingAccount({
          name: "Foreign funding",
          currency: "PTS",
          rpm: 10000,
          tpm: 10000000,
          concurrency: 1000,
        });
        const credit = (accountId: string, amount: string) =>
          ledger.creditWallet({
            billing_account_id: accountId,
            currency: "PTS",
            external_ref: "claim-ownership-funding",
            amount_atoms: amount,
            kind: "CASH",
          });
        const source = await credit(f.billingAccount.id, "100");
        const other = await credit(foreign.id, "200");
        const expires = new Date(Date.now() + 60_000).toISOString();
        const [invalid, valid] = await Promise.all([
          acquireChatHold(ledger, f, f.billingAccount.id, expires, {
            customer_atoms: "15",
            supplier_atoms: "9",
          }),
          acquireChatHold(ledger, f, foreign.id, expires, {
            customer_atoms: "15",
            supplier_atoms: "9",
          }),
        ]);
        expect(invalid.res.ok && valid.res.ok).toBe(true);
        const lease = crypto.randomUUID();
        const walletLease = action === "settle with wallet lease" ? crypto.randomUUID() : null;
        await db.begin(async (tx) => {
          await tx`INSERT INTO public.supplier_leases (id, node_id, account_id, currency, cell, expires_at, remaining_atoms)
            SELECT ${lease}::uuid, 'claim-fixture', (supplier_holds->0->>'account_id')::uuid,
              supplier_holds->0->>'currency', (supplier_holds->0->>'cell')::smallint, expires_at, 9
            FROM public.billing_holds WHERE request_id = ${invalid.requestId}::uuid`;
          await tx`UPDATE public.billing_holds SET supplier_lease_id = ${lease}::uuid,
            lot_allocations = jsonb_set(lot_allocations, '{0,lot_id}', to_jsonb(${other.lot_id}::text))
            WHERE request_id = ${invalid.requestId}::uuid`;
          if (walletLease) {
            await tx`INSERT INTO public.wallet_leases (id, node_id, wallet_id, currency, expires_at, remaining_atoms, lot_allocations)
              SELECT ${walletLease}::uuid, 'claim-fixture', wallet_id, 'PTS', expires_at, held_atoms,
                jsonb_set(lot_allocations, '{0,expires_at_ms}', 'null'::jsonb)
              FROM public.billing_holds WHERE request_id = ${invalid.requestId}::uuid`;
            await tx`UPDATE public.billing_holds SET wallet_lease_id = ${walletLease}::uuid, lot_allocations = '[]'::jsonb
              WHERE request_id = ${invalid.requestId}::uuid`;
          }
        });
        const commit = ({ requestId, attemptId }: typeof invalid, accountId: string) => {
          const input = makeChatCommit(f, requestId, attemptId, accountId, "6", "4");
          delete input.billing_account_id;
          return ledger.commitTerminal(input);
        };
        if (action === "release") {
          await expect(ledger.releaseHold(invalid.requestId)).rejects.toThrow("Wallet funding");
          expect(await ledger.getWalletWithLots(foreign.id, "PTS")).toMatchObject({
            available_atoms: "185",
            reserved_atoms: "15",
            lots: [{ reserved_atoms: "15" }],
          });
          expect(await commit(valid, foreign.id)).toMatchObject({ ok: true, customer_atoms: "10" });
        } else {
          const [bad, good] = await Promise.allSettled([
            commit(invalid, f.billingAccount.id),
            commit(valid, foreign.id),
          ]);
          expect(bad).toMatchObject({
            status: "fulfilled",
            value: { ok: false, code: "invalid_state" },
          });
          expect(good).toMatchObject({
            status: "fulfilled",
            value: { ok: true, customer_atoms: "10" },
          });
        }
        expect(await ledger.getWalletWithLots(f.billingAccount.id, "PTS")).toMatchObject({
          available_atoms: "85",
          reserved_atoms: "15",
          lots: [{ reserved_atoms: "15" }],
        });
        expect(await ledger.getWalletWithLots(foreign.id, "PTS")).toMatchObject({
          available_atoms: "190",
          reserved_atoms: "0",
          spent_atoms: "10",
          lots: [{ available_atoms: "190", reserved_atoms: "0", spent_atoms: "10" }],
        });
        const [state] =
          await db`SELECT h.state, h.supplier_lease_id, h.wallet_lease_id, l.remaining_atoms::text
          FROM public.billing_holds h JOIN public.supplier_leases l ON l.id = ${lease}::uuid
          WHERE h.request_id = ${invalid.requestId}::uuid`;
        expect(state).toEqual({
          state: "HELD",
          supplier_lease_id: lease,
          wallet_lease_id: walletLease,
          remaining_atoms: "9",
        });
        if (walletLease) {
          await db`UPDATE public.wallet_leases
            SET lot_allocations = jsonb_set(lot_allocations, '{0,lot_id}', to_jsonb(${source.lot_id}::text))
            WHERE id = ${walletLease}::uuid`;
        } else {
          await db`UPDATE public.billing_holds
            SET lot_allocations = jsonb_set(lot_allocations, '{0,lot_id}', to_jsonb(${source.lot_id}::text))
            WHERE request_id = ${invalid.requestId}::uuid`;
        }
        expect(await commit(invalid, f.billingAccount.id)).toMatchObject({
          ok: true,
          customer_atoms: "10",
        });
        expect(await commit(invalid, f.billingAccount.id)).toMatchObject({
          ok: true,
          replayed: true,
        });
        expect(await ledger.auditConservation()).toMatchObject({ ok: true });
      } finally {
        await ledger.drain();
      }
    }),
);

test.each(["CASH", "GRANT"] as const)(
  "symptom: missing cached %s expiry prevents a funded hold from being swept",
  (kind) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const lotExpiry = kind === "GRANT" ? new Date(Date.now() + 3_600_000).toISOString() : null;
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "claim-expiry-funding",
        amount_atoms: "100",
        kind,
        ...(lotExpiry ? { expires_at: lotExpiry } : {}),
      });
      const expires = new Date(Date.now() + 60_000).toISOString();
      const [first, second] = await Promise.all([
        acquireChatHold(f.ledger, f, f.billingAccount.id, expires, {
          customer_atoms: "15",
          supplier_atoms: "9",
        }),
        acquireChatHold(f.ledger, f, f.billingAccount.id, expires, {
          customer_atoms: "12",
          supplier_atoms: "9",
        }),
      ]);
      expect(first.res.ok && second.res.ok).toBe(true);
      const lease = crypto.randomUUID();
      await db.begin(async (tx) => {
        await tx`INSERT INTO public.wallet_leases (id, node_id, wallet_id, currency, expires_at, remaining_atoms, lot_allocations)
        SELECT ${lease}::uuid, 'timeout-fixture', wallet_id, 'PTS', ${expires}, 27,
          jsonb_build_array(jsonb_build_object('lot_id', lot_allocations->0->>'lot_id', 'amount_atoms', '27'))
        FROM public.billing_holds WHERE request_id = ${first.requestId}::uuid`;
        await tx`UPDATE public.billing_holds SET wallet_lease_id = ${lease}::uuid, lot_allocations = '[]'::jsonb
        WHERE request_id IN (${first.requestId}::uuid, ${second.requestId}::uuid)`;
        await tx`UPDATE public.billing_holds SET expires_at = now() WHERE request_id = ${first.requestId}::uuid`;
      });
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
      expect(await f.ledger.sweepTimedOutHolds(1)).toBe(1);
      const [state] = await db`SELECT h.state, h.wallet_lease_id, l.remaining_atoms::text,
      l.lot_allocations->0->'expires_at_ms' AS expires_at_ms
      FROM public.billing_holds h JOIN public.wallet_leases l ON l.id = ${lease}::uuid
      WHERE h.request_id = ${first.requestId}::uuid`;
      expect(state).toEqual({
        state: "UNKNOWN",
        wallet_lease_id: null,
        remaining_atoms: "12",
        expires_at_ms: lotExpiry ? Date.parse(lotExpiry) : null,
      });
      expect(await f.ledger.releaseHold(first.requestId)).toBe(true);
      expect(await f.ledger.releaseHold(second.requestId)).toBe(true);
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
    }),
);

test.each(["hold", "wallet lease"] as const)(
  "symptom: an owned zero-atom allocation on a %s blocks settlement",
  (source) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const credit = (amount: string) =>
        f.ledger.creditWallet({
          billing_account_id: f.billingAccount.id,
          currency: "PTS",
          external_ref: `zero-allocation-${amount}`,
          amount_atoms: amount,
          kind: "CASH",
        });
      const expires = new Date(Date.now() + 60_000).toISOString();
      const acquire = (amount: string) =>
        acquireChatHold(f.ledger, f, f.billingAccount.id, expires, {
          customer_atoms: amount,
          supplier_atoms: "9",
        });
      const oldLot = await credit("1");
      const first = await acquire("1");
      expect(first.res.ok).toBe(true);
      expect(
        await f.ledger.commitTerminal(
          makeChatCommit(f, first.requestId, first.attemptId, f.billingAccount.id, "1", "0"),
        ),
      ).toMatchObject({ ok: true, customer_atoms: "1" });
      await credit("100");
      const second = await acquire("15");
      expect(second.res.ok).toBe(true);
      await db`UPDATE public.billing_holds SET lot_allocations = lot_allocations || jsonb_build_array(
      jsonb_build_object('lot_id', ${oldLot.lot_id}::text, 'amount_atoms', '0'))
      WHERE request_id = ${second.requestId}::uuid`;
      if (source === "wallet lease") {
        const id = crypto.randomUUID();
        await db.begin(async (tx) => {
          await tx`INSERT INTO public.wallet_leases (id, node_id, wallet_id, currency, expires_at, remaining_atoms, lot_allocations)
          SELECT ${id}::uuid, 'zero-allocation-fixture', wallet_id, 'PTS', expires_at, held_atoms, lot_allocations
          FROM public.billing_holds WHERE request_id = ${second.requestId}::uuid`;
          await tx`UPDATE public.billing_holds SET wallet_lease_id = ${id}::uuid, lot_allocations = '[]'::jsonb
          WHERE request_id = ${second.requestId}::uuid`;
        });
      }
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
      expect(
        await f.ledger.commitTerminal(
          makeChatCommit(f, second.requestId, second.attemptId, f.billingAccount.id, "6", "4"),
        ),
      ).toMatchObject({ ok: true, customer_atoms: "10" });
      const [closedLot] =
        await db`SELECT available_atoms::text, reserved_atoms::text, spent_atoms::text
      FROM public.wallet_lots WHERE id = ${oldLot.lot_id}::uuid`;
      expect(closedLot).toEqual({ available_atoms: "0", reserved_atoms: "0", spent_atoms: "1" });
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
    }),
);

test("symptom: batched idle close clears a wallet lease with a non-string allocation", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const nodeId = crypto.randomUUID();
    const ledger = createLedgerEngine(db, { nodeId, leaseIdleReleaseMs: 60_000 });
    try {
      const other = await f.catalog.upsertBillingAccount({
        name: "Funded idle wallet",
        currency: "PTS",
        rpm: 10000,
        tpm: 10000000,
        concurrency: 1000,
      });
      const expires = new Date(Date.now() + 60_000).toISOString();
      for (const account of [f.billingAccount, other]) {
        await ledger.creditWallet({
          billing_account_id: account.id,
          currency: "PTS",
          external_ref: "idle-close-funding",
          amount_atoms: "100000000",
          kind: "CASH",
        });
        await warmChatLeases(ledger, f, account.id, expires);
      }
      const [invalid] = await db<{ id: string; remaining_atoms: string }[]>`
        SELECT l.id, l.remaining_atoms::text FROM public.wallet_leases l
        JOIN public.wallets w ON w.id = l.wallet_id
        WHERE l.node_id = ${nodeId} AND l.state = 'ACTIVE' AND w.billing_account_id = ${f.billingAccount.id}::uuid
      `;
      if (!invalid) throw new Error("Expected a warm wallet lease");
      expect(await ledger.auditConservation()).toMatchObject({ ok: true });
      await db`UPDATE public.wallet_leases SET lot_allocations = jsonb_set(lot_allocations, '{0,amount_atoms}', to_jsonb(remaining_atoms))
        WHERE id = ${invalid.id}::uuid`;
      expect(await ledger.auditConservation()).toMatchObject({ ok: false });
      await ledger.releaseIdleLeases();
      const leases =
        await db`SELECT id, state, remaining_atoms::text FROM public.wallet_leases WHERE node_id = ${nodeId}`;
      expect(leases).toHaveLength(2);
      expect(leases).toContainEqual({ ...invalid, state: "ACTIVE" });
      expect(leases).toContainEqual({
        id: expect.any(String),
        state: "CLOSED",
        remaining_atoms: "0",
      });
    } finally {
      await ledger.drain();
    }
  }));

test.each([
  "short-lot-reserve",
  "missing-lot",
  "foreign-lot",
  "overcommitted-lease",
  "credit-on-wallet-lease",
] as const)(
  "symptom: markUnknown bypasses wallet lease funding validation on %s and detaches an unbacked hold",
  (defect) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const foreign = await createCatalogRepository(db).upsertBillingAccount({
        name: "Foreign wallet for markUnknown funding check",
        currency: "PTS",
        rpm: 10000,
        tpm: 10000000,
        concurrency: 1000,
      });
      const source = await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: `mark-unknown-source-${defect}`,
        amount_atoms: "100",
        kind: "CASH",
      });
      const other = await f.ledger.creditWallet({
        billing_account_id: foreign.id,
        currency: "PTS",
        external_ref: `mark-unknown-foreign-${defect}`,
        amount_atoms: "100",
        kind: "CASH",
      });
      const expires = new Date(Date.now() + 60_000).toISOString();
      const first = await acquireChatHold(f.ledger, f, f.billingAccount.id, expires, {
        customer_atoms: "15",
        supplier_atoms: "9",
      });
      const peer = await acquireChatHold(f.ledger, f, f.billingAccount.id, expires, {
        customer_atoms: "12",
        supplier_atoms: "9",
      });
      expect(first.res.ok && peer.res.ok).toBe(true);

      const walletLeaseId = crypto.randomUUID();
      const supplierLeaseId = crypto.randomUUID();
      await db.begin(async (tx) => {
        await tx`INSERT INTO public.wallet_leases (id, node_id, wallet_id, currency, expires_at, remaining_atoms, lot_allocations)
          SELECT ${walletLeaseId}::uuid, 'mark-unknown-fixture', wallet_id, 'PTS', ${expires}, 27,
            jsonb_build_array(jsonb_build_object('lot_id', ${source.lot_id}::text, 'amount_atoms', '27', 'expires_at_ms', null))
          FROM public.billing_holds WHERE request_id = ${first.requestId}::uuid`;
        await tx`INSERT INTO public.supplier_leases (id, node_id, account_id, currency, cell, expires_at, remaining_atoms)
          SELECT ${supplierLeaseId}::uuid, 'mark-unknown-fixture', (supplier_holds->0->>'account_id')::uuid,
            supplier_holds->0->>'currency', (supplier_holds->0->>'cell')::smallint, ${expires}, 9
          FROM public.billing_holds WHERE request_id = ${first.requestId}::uuid`;
        await tx`UPDATE public.billing_holds SET wallet_lease_id = ${walletLeaseId}::uuid, lot_allocations = '[]'::jsonb
          WHERE request_id IN (${first.requestId}::uuid, ${peer.requestId}::uuid)`;
        await tx`UPDATE public.billing_holds SET supplier_lease_id = ${supplierLeaseId}::uuid
          WHERE request_id = ${first.requestId}::uuid`;
      });
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });

      if (defect === "short-lot-reserve") {
        await db.begin(async (tx) => {
          await tx`UPDATE public.wallet_lots SET reserved_atoms = reserved_atoms - 1, available_atoms = available_atoms + 1
            WHERE id = ${source.lot_id}::uuid`;
          await tx`UPDATE public.wallets SET reserved_atoms = reserved_atoms - 1, available_atoms = available_atoms + 1
            WHERE id = ${source.wallet_id}::uuid`;
        });
      } else if (defect === "missing-lot") {
        await db`UPDATE public.wallet_leases
          SET lot_allocations = jsonb_set(lot_allocations, '{0,lot_id}', to_jsonb(${crypto.randomUUID()}::text))
          WHERE id = ${walletLeaseId}::uuid`;
      } else if (defect === "foreign-lot") {
        await db.begin(async (tx) => {
          await tx`UPDATE public.wallet_lots SET reserved_atoms = 27, available_atoms = 73 WHERE id = ${other.lot_id}::uuid`;
          await tx`UPDATE public.wallets SET reserved_atoms = 27, available_atoms = 73 WHERE id = ${other.wallet_id}::uuid`;
          await tx`UPDATE public.wallet_leases
            SET lot_allocations = jsonb_set(lot_allocations, '{0,lot_id}', to_jsonb(${other.lot_id}::text))
            WHERE id = ${walletLeaseId}::uuid`;
        });
      } else if (defect === "overcommitted-lease") {
        await db.begin(async (tx) => {
          await tx`UPDATE public.wallet_leases
            SET remaining_atoms = 26, lot_allocations = jsonb_set(lot_allocations, '{0,amount_atoms}', '"26"'::jsonb)
            WHERE id = ${walletLeaseId}::uuid`;
          await tx`UPDATE public.wallet_lots SET reserved_atoms = reserved_atoms - 1, available_atoms = available_atoms + 1
            WHERE id = ${source.lot_id}::uuid`;
          await tx`UPDATE public.wallets SET reserved_atoms = reserved_atoms - 1, available_atoms = available_atoms + 1
            WHERE id = ${source.wallet_id}::uuid`;
        });
      } else {
        await db.begin(async (tx) => {
          await tx`UPDATE public.billing_holds SET credit_atoms = 5 WHERE request_id = ${first.requestId}::uuid`;
          await tx`UPDATE public.wallets SET credit_reserved_atoms = 5 WHERE id = ${source.wallet_id}::uuid`;
        });
      }
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: false });

      const holdState = () => db`
        SELECT h.state, h.wallet_lease_id, h.supplier_lease_id, h.lot_allocations,
          wl.remaining_atoms::text AS wallet_remaining, sl.remaining_atoms::text AS supplier_remaining
        FROM public.billing_holds h
        JOIN public.wallet_leases wl ON wl.id = ${walletLeaseId}::uuid
        JOIN public.supplier_leases sl ON sl.id = ${supplierLeaseId}::uuid
        WHERE h.request_id = ${first.requestId}::uuid`;
      const before = await holdState();

      await db`UPDATE public.billing_holds SET expires_at = now() WHERE request_id = ${first.requestId}::uuid`;
      expect(await f.ledger.sweepTimedOutHolds(1)).toBe(0);
      expect(await holdState()).toEqual(before);

      await expect(f.ledger.markUnknown(first.requestId)).rejects.toThrow("Wallet lease");
      expect(await holdState()).toEqual(before);

      if (defect === "short-lot-reserve") {
        await db.begin(async (tx) => {
          await tx`UPDATE public.wallet_lots SET reserved_atoms = reserved_atoms + 1, available_atoms = available_atoms - 1
            WHERE id = ${source.lot_id}::uuid`;
          await tx`UPDATE public.wallets SET reserved_atoms = reserved_atoms + 1, available_atoms = available_atoms - 1
            WHERE id = ${source.wallet_id}::uuid`;
        });
      } else if (defect === "missing-lot") {
        await db`UPDATE public.wallet_leases
          SET lot_allocations = jsonb_set(lot_allocations, '{0,lot_id}', to_jsonb(${source.lot_id}::text))
          WHERE id = ${walletLeaseId}::uuid`;
      } else if (defect === "foreign-lot") {
        await db.begin(async (tx) => {
          await tx`UPDATE public.wallet_lots SET reserved_atoms = 0, available_atoms = 100 WHERE id = ${other.lot_id}::uuid`;
          await tx`UPDATE public.wallets SET reserved_atoms = 0, available_atoms = 100 WHERE id = ${other.wallet_id}::uuid`;
          await tx`UPDATE public.wallet_leases
            SET lot_allocations = jsonb_set(lot_allocations, '{0,lot_id}', to_jsonb(${source.lot_id}::text))
            WHERE id = ${walletLeaseId}::uuid`;
        });
      } else if (defect === "overcommitted-lease") {
        await db.begin(async (tx) => {
          await tx`UPDATE public.wallet_leases
            SET remaining_atoms = 27, lot_allocations = jsonb_set(lot_allocations, '{0,amount_atoms}', '"27"'::jsonb)
            WHERE id = ${walletLeaseId}::uuid`;
          await tx`UPDATE public.wallet_lots SET reserved_atoms = reserved_atoms + 1, available_atoms = available_atoms - 1
            WHERE id = ${source.lot_id}::uuid`;
          await tx`UPDATE public.wallets SET reserved_atoms = reserved_atoms + 1, available_atoms = available_atoms - 1
            WHERE id = ${source.wallet_id}::uuid`;
        });
      } else {
        await db.begin(async (tx) => {
          await tx`UPDATE public.billing_holds SET credit_atoms = 0 WHERE request_id = ${first.requestId}::uuid`;
          await tx`UPDATE public.wallets SET credit_reserved_atoms = 0 WHERE id = ${source.wallet_id}::uuid`;
        });
      }

      expect(await f.ledger.markUnknown(first.requestId)).toBe(true);
      const [detached] = await holdState();
      expect(detached).toEqual({
        state: "UNKNOWN",
        wallet_lease_id: null,
        supplier_lease_id: null,
        lot_allocations: [{ lot_id: source.lot_id, amount_atoms: "15" }],
        wallet_remaining: "12",
        supplier_remaining: "0",
      });
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
      expect(await f.ledger.releaseHold(first.requestId)).toBe(true);
      expect(await f.ledger.releaseHold(peer.requestId)).toBe(true);
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    }),
);

test.each(["CASH", "GRANT"] as const)(
  "symptom: markUnknown fails or drops expiry metadata when a backed %s wallet lease lacks cached expires_at_ms",
  (kind) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const lotExpiry = kind === "GRANT" ? new Date(Date.now() + 3_600_000).toISOString() : null;
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: `mark-unknown-expiry-${kind}`,
        amount_atoms: "100",
        kind,
        ...(lotExpiry ? { expires_at: lotExpiry } : {}),
      });
      const expires = new Date(Date.now() + 60_000).toISOString();
      const [first, second] = await Promise.all([
        acquireChatHold(f.ledger, f, f.billingAccount.id, expires, {
          customer_atoms: "15",
          supplier_atoms: "9",
        }),
        acquireChatHold(f.ledger, f, f.billingAccount.id, expires, {
          customer_atoms: "12",
          supplier_atoms: "9",
        }),
      ]);
      expect(first.res.ok && second.res.ok).toBe(true);
      const lease = crypto.randomUUID();
      await db.begin(async (tx) => {
        await tx`INSERT INTO public.wallet_leases (id, node_id, wallet_id, currency, expires_at, remaining_atoms, lot_allocations)
          SELECT ${lease}::uuid, 'mark-unknown-expiry', wallet_id, 'PTS', ${expires}, 27,
            jsonb_build_array(jsonb_build_object('lot_id', lot_allocations->0->>'lot_id', 'amount_atoms', '27'))
          FROM public.billing_holds WHERE request_id = ${first.requestId}::uuid`;
        await tx`UPDATE public.billing_holds SET wallet_lease_id = ${lease}::uuid, lot_allocations = '[]'::jsonb
          WHERE request_id IN (${first.requestId}::uuid, ${second.requestId}::uuid)`;
      });
      expect(await f.ledger.markUnknown(first.requestId)).toBe(true);
      const [state] = await db`
        SELECT h.state, h.wallet_lease_id, l.remaining_atoms::text,
          l.lot_allocations->0->'expires_at_ms' AS expires_at_ms
        FROM public.billing_holds h JOIN public.wallet_leases l ON l.id = ${lease}::uuid
        WHERE h.request_id = ${first.requestId}::uuid`;
      expect(state).toEqual({
        state: "UNKNOWN",
        wallet_lease_id: null,
        remaining_atoms: "12",
        expires_at_ms: lotExpiry ? Date.parse(lotExpiry) : null,
      });
      expect(await f.ledger.releaseHold(first.requestId)).toBe(true);
      expect(await f.ledger.releaseHold(second.requestId)).toBe(true);
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    }),
);

test.each(["release", "switch"] as const)(
  "symptom: %s detaches a hold from an overcommitted shared wallet lease and strips peer coverage",
  (operation) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const leased = createLedgerEngine(db, { enableLeases: true });
      try {
        await leased.creditWallet({
          billing_account_id: f.billingAccount.id,
          currency: "PTS",
          external_ref: `overcommitted-wallet-${operation}`,
          amount_atoms: "100000",
          kind: "CASH",
        });
        const expires = new Date(Date.now() + 60_000).toISOString();
        await warmChatLeases(leased, f, f.billingAccount.id, expires);
        const first = await acquireChatHold(leased, f, f.billingAccount.id, expires, {
          customer_atoms: "15",
          supplier_atoms: "9",
        });
        const peer = await acquireChatHold(leased, f, f.billingAccount.id, expires, {
          customer_atoms: "12",
          supplier_atoms: "9",
        });
        expect(first.res.ok && peer.res.ok).toBe(true);

        const [leasedRow] = await db<
          {
            wallet_lease_id: string | null;
            peer_wallet_lease_id: string | null;
            remaining_atoms: string;
          }[]
        >`
          SELECT h1.wallet_lease_id::text, h2.wallet_lease_id::text AS peer_wallet_lease_id,
            wl.remaining_atoms::text
          FROM public.billing_holds h1
          JOIN public.billing_holds h2 ON h2.request_id = ${peer.requestId}::uuid
          JOIN public.wallet_leases wl ON wl.id = h1.wallet_lease_id
          WHERE h1.request_id = ${first.requestId}::uuid`;
        expect(leasedRow?.wallet_lease_id).toBeTruthy();
        expect(leasedRow?.peer_wallet_lease_id).toBe(leasedRow?.wallet_lease_id);
        const walletLeaseId = leasedRow!.wallet_lease_id!;
        const originalRemainder = BigInt(leasedRow!.remaining_atoms);

        await db`UPDATE public.wallet_leases
          SET remaining_atoms = 26,
            lot_allocations = jsonb_set(lot_allocations, '{0,amount_atoms}', '"26"'::jsonb)
          WHERE id = ${walletLeaseId}::uuid`;

        if (operation === "release") {
          await expect(leased.releaseHold(first.requestId)).rejects.toThrow("Wallet lease");
        } else {
          expect(
            await leased.switchSupplierAttempt({
              request_id: first.requestId,
              failed_attempt_id: first.attemptId,
              failed_outcome: "FAILED",
              next_attempt_id: crypto.randomUUID(),
              next_channel_id: f.channelB.id,
              next_account_id: f.accountB.id,
              next_currency: "USD",
              next_supplier_atoms: "9",
              next_supplier_cost_version_id: f.costPrice.id,
              next_customer_price_version_id: f.flatBillingPrice.id,
              required_customer_atoms: "20",
            }),
          ).toMatchObject({ ok: false, code: "hold_not_active" });
        }

        const [unchanged] = await db<
          {
            state: string;
            wallet_lease_id: string | null;
            remaining_atoms: string;
          }[]
        >`
          SELECT h.state, h.wallet_lease_id::text, wl.remaining_atoms::text
          FROM public.billing_holds h
          JOIN public.wallet_leases wl ON wl.id = ${walletLeaseId}::uuid
          WHERE h.request_id = ${first.requestId}::uuid`;
        expect(unchanged).toEqual({
          state: "HELD",
          wallet_lease_id: walletLeaseId,
          remaining_atoms: "26",
        });

        await db`UPDATE public.wallet_leases
          SET remaining_atoms = ${originalRemainder.toString()}::numeric,
            lot_allocations = jsonb_set(lot_allocations, '{0,amount_atoms}', to_jsonb(${originalRemainder.toString()}::text))
          WHERE id = ${walletLeaseId}::uuid`;

        if (operation === "release") {
          expect(await leased.releaseHold(first.requestId)).toBe(true);
        } else {
          expect(
            await leased.switchSupplierAttempt({
              request_id: first.requestId,
              failed_attempt_id: first.attemptId,
              failed_outcome: "FAILED",
              next_attempt_id: crypto.randomUUID(),
              next_channel_id: f.channelB.id,
              next_account_id: f.accountB.id,
              next_currency: "USD",
              next_supplier_atoms: "9",
              next_supplier_cost_version_id: f.costPrice.id,
              next_customer_price_version_id: f.flatBillingPrice.id,
              required_customer_atoms: "20",
            }),
          ).toMatchObject({ ok: true });
          expect(await leased.releaseHold(first.requestId)).toBe(true);
        }
        expect(await leased.releaseHold(peer.requestId)).toBe(true);
        expect(await leased.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
      } finally {
        await leased.drain();
      }
    }),
);
