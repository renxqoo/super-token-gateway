import { expect, test } from "bun:test";
import type { SQL } from "bun";
import { createLedgerEngine } from "@gateway/ledger";
import { acquireChatHold, seedFixture, warmChatLeases, withLedgerDb } from "./ledger-fixture.ts";

async function waitForRebindLock(db: SQL, pid: number, resource: string) {
  const deadline = performance.now() + 2_000;
  while (performance.now() < deadline) {
    const [activity] = await db<{ waiting: boolean }[]>`SELECT EXISTS (
      SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
        AND ${pid}::int = ANY(pg_blocking_pids(pid))) AS waiting`;
    if (activity?.waiting) return;
    await Bun.sleep(10);
  }
  throw new Error(`Same-amount rebind did not wait for ${resource}`);
}

test.each(["batched", "single"] as const)(
  "symptom: %s rebind accepts a single claim on an overcommitted shared supplier lease",
  (path) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const { ledger, billingAccount } = f;
      const accountId = f.accountA.id;
      const expires = new Date(Date.now() + 60_000).toISOString();
      await ledger.creditWallet({
        billing_account_id: billingAccount.id,
        currency: "PTS",
        kind: "CASH",
        external_ref: "shared-rebind-budget",
        amount_atoms: "100",
      });
      const [first, peer] = await Promise.all([
        acquireChatHold(ledger, f, billingAccount.id, expires, {
          attempt_id: "00000000-0000-4000-8000-000000000000",
          customer_atoms: "15",
          supplier_atoms: "37",
        }),
        acquireChatHold(ledger, f, billingAccount.id, expires, {
          attempt_id: "00000000-0000-4000-8000-000000000013",
          customer_atoms: "12",
          supplier_atoms: "80",
        }),
      ]);
      if (!first.res.ok || first.res.replayed) throw new Error("Expected a fresh supplier hold");
      const cell = first.res.supplier_cell;
      expect(peer.res).toMatchObject({ ok: true, supplier_cell: cell });
      const leaseId = crypto.randomUUID();
      const setReserve = async (atoms: number) =>
        db.begin(async (tx) => {
          await tx`UPDATE public.supplier_leases SET remaining_atoms = ${atoms} WHERE id = ${leaseId}::uuid`;
          await tx`UPDATE public.supplier_cells SET reserved_atoms = ${atoms}
          WHERE account_id = ${accountId}::uuid AND currency = 'USD' AND cell = ${cell}`;
        });
      await db.begin(async (tx) => {
        await tx`INSERT INTO public.supplier_leases (id, node_id, account_id, currency, cell, expires_at, remaining_atoms)
          VALUES (${leaseId}::uuid, 'shared-rebind-fixture', ${accountId}::uuid, 'USD', ${cell}, ${expires}, 117)`;
        await tx`UPDATE public.billing_holds SET supplier_lease_id = ${leaseId}::uuid
          WHERE request_id IN (${first.requestId}::uuid, ${peer.requestId}::uuid)`;
      });
      expect(await ledger.auditConservation()).toMatchObject({ ok: true });
      await setReserve(116);
      expect(await ledger.auditConservation()).toMatchObject({
        ok: false,
        reservation_mismatches: 1,
      });
      const next = {
        request_id: first.requestId,
        failed_attempt_id: first.attemptId,
        failed_outcome: "FAILED" as const,
        next_attempt_id: crypto.randomUUID(),
        next_account_id: accountId,
        next_channel_id: f.channelA.id,
        next_currency: "USD",
        next_supplier_atoms: "37",
        ...(path === "single" ? { required_customer_atoms: "15" } : {}),
      };
      const holds = () => db`SELECT request_id, supplier_lease_id, supplier_holds::text
        FROM public.billing_holds WHERE request_id IN (${first.requestId}::uuid, ${peer.requestId}::uuid) ORDER BY request_id`;
      const before = await holds();
      expect(await ledger.switchSupplierAttempt(next)).toMatchObject({
        ok: false,
        code: "hold_not_active",
      });
      expect(await holds()).toEqual(before);
      await setReserve(117);
      if (path === "batched") {
        const setPeerAmount = (tx: SQL, atoms: string) => tx`UPDATE public.billing_holds
          SET supplier_holds = jsonb_set(supplier_holds, '{0,held_atoms}', to_jsonb(${atoms}::text))
          WHERE request_id = ${peer.requestId}::uuid`;
        let switching: ReturnType<typeof ledger.switchSupplierAttempt> | undefined;
        try {
          await db.begin(async (tx) => {
            const [blocker] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid
              FROM public.supplier_leases WHERE id = ${leaseId}::uuid FOR KEY SHARE`;
            if (!blocker) throw new Error("Expected the supplier lease to be held for admission");
            await setPeerAmount(tx, "81");
            switching = ledger.switchSupplierAttempt(next);
            void switching.catch(() => undefined);
            await waitForRebindLock(db, blocker.pid, "the supplier lease admission lock");
          });
        } catch (error) {
          await switching?.catch(() => undefined);
          throw error;
        }
        expect(await switching).toMatchObject({ ok: false, code: "hold_not_active" });
        await setPeerAmount(db, "80");
      }
      expect(await ledger.switchSupplierAttempt(next)).toMatchObject({ ok: true, next_cell: cell });
      expect(await ledger.getSupplierBalance(accountId, "USD")).toMatchObject({
        reserved_atoms: "117",
        spent_atoms: "0",
      });
      expect(await ledger.auditConservation()).toMatchObject({ ok: true });
    }),
);

test.each(["queued", "single"] as const)(
  "symptom: %s ambiguous switch detaches a claim from an overcommitted shared supplier lease",
  (path) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const { ledger, billingAccount } = f;
      const accountId = f.accountA.id;
      const expires = new Date(Date.now() + 60_000).toISOString();
      await ledger.creditWallet({
        billing_account_id: billingAccount.id,
        currency: "PTS",
        kind: "CASH",
        external_ref: `shared-ambiguous-switch-${path}`,
        amount_atoms: "100",
      });
      const [first, peer] = await Promise.all([
        acquireChatHold(ledger, f, billingAccount.id, expires, {
          attempt_id: "00000000-0000-4000-8000-000000000000",
          customer_atoms: "15",
          supplier_atoms: "37",
        }),
        acquireChatHold(ledger, f, billingAccount.id, expires, {
          attempt_id: "00000000-0000-4000-8000-000000000013",
          customer_atoms: "12",
          supplier_atoms: "80",
        }),
      ]);
      if (!first.res.ok || first.res.replayed) throw new Error("Expected a fresh supplier hold");
      const cell = first.res.supplier_cell;
      expect(peer.res).toMatchObject({ ok: true, supplier_cell: cell });
      const leaseId = crypto.randomUUID();
      const setReserve = (atoms: number) =>
        db.begin(async (tx) => {
          await tx`UPDATE public.supplier_leases SET remaining_atoms = ${atoms} WHERE id = ${leaseId}::uuid`;
          await tx`UPDATE public.supplier_cells SET reserved_atoms = ${atoms}
            WHERE account_id = ${accountId}::uuid AND currency = 'USD' AND cell = ${cell}`;
        });
      await db.begin(async (tx) => {
        await tx`INSERT INTO public.supplier_leases (id, node_id, account_id, currency, cell, expires_at, remaining_atoms)
          VALUES (${leaseId}::uuid, 'shared-ambiguous-fixture', ${accountId}::uuid, 'USD', ${cell}, ${expires}, 116)`;
        await tx`UPDATE public.billing_holds SET supplier_lease_id = ${leaseId}::uuid
          WHERE request_id IN (${first.requestId}::uuid, ${peer.requestId}::uuid)`;
        await tx`UPDATE public.supplier_cells SET reserved_atoms = 116
          WHERE account_id = ${accountId}::uuid AND currency = 'USD' AND cell = ${cell}`;
      });
      const next = {
        request_id: first.requestId,
        failed_attempt_id: first.attemptId,
        failed_outcome: "UNKNOWN" as const,
        next_attempt_id: crypto.randomUUID(),
        next_account_id: f.accountB.id,
        next_channel_id: f.channelB.id,
        next_currency: "USD",
        next_supplier_atoms: "41",
        ...(path === "single" ? { required_customer_atoms: "15" } : {}),
      };
      expect(await ledger.switchSupplierAttempt(next)).toMatchObject({
        ok: false,
        code: "hold_not_active",
      });
      const [retained] = await db`
        SELECT h.supplier_lease_id, l.remaining_atoms::text
        FROM public.billing_holds h JOIN public.supplier_leases l ON l.id = ${leaseId}::uuid
        WHERE h.request_id = ${first.requestId}::uuid`;
      expect(retained).toEqual({ supplier_lease_id: leaseId, remaining_atoms: "116" });
      expect(await ledger.getSupplierBalance(f.accountB.id, "USD")).toMatchObject({
        reserved_atoms: "0",
      });
      await setReserve(117);
      expect(await ledger.switchSupplierAttempt(next)).toMatchObject({ ok: true });
      expect(await ledger.releaseHold(first.requestId)).toBe(true);
      expect(await ledger.releaseHold(peer.requestId)).toBe(true);
      expect(await ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    }),
);

test.each(
  (["batched", "single"] as const).flatMap((path) =>
    (["short lease", "short cell", "wrong cell"] as const).map((defect) => [path, defect] as const),
  ),
)("symptom: %s same-amount rebind accepts a supplier reservation with a %s", (path, defect) =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const { ledger, billingAccount } = f;
    const account = f.accountA.id;
    const expires = new Date(Date.now() + 60_000).toISOString();
    await ledger.creditWallet({
      billing_account_id: billingAccount.id,
      currency: "PTS",
      kind: "CASH",
      external_ref: "same-amount-rebind",
      amount_atoms: "100",
    });
    const [bad, good] = await Promise.all([
      acquireChatHold(ledger, f, billingAccount.id, expires, {
        customer_atoms: "15",
        supplier_atoms: "37",
      }),
      acquireChatHold(ledger, f, billingAccount.id, expires, {
        customer_atoms: "12",
        supplier_atoms: "37",
        supplier_account_id: f.accountC.id,
        supplier_channel_id: f.channelC.id,
      }),
    ]);
    if (!bad.res.ok || bad.res.replayed || !good.res.ok || good.res.replayed)
      throw new Error("Expected fresh funded holds");
    const cell = bad.res.supplier_cell;
    const grantCell = defect === "wrong cell" ? (cell + 1) % 16 : cell;
    const leaseId = crypto.randomUUID();
    await db.begin(async (tx) => {
      await tx`INSERT INTO public.supplier_leases (id, node_id, account_id, currency, cell, remaining_atoms, expires_at)
        VALUES (${leaseId}::uuid, 'rebind-fixture', ${account}::uuid, 'USD', ${grantCell}, ${defect === "short lease" ? 36 : 37}, ${expires})`;
      await tx`UPDATE public.billing_holds SET supplier_lease_id = ${leaseId}::uuid WHERE request_id = ${bad.requestId}::uuid`;
      if (defect === "short cell") {
        await tx`UPDATE public.supplier_cells SET reserved_atoms = 36
          WHERE account_id = ${account}::uuid AND currency = 'USD' AND cell = ${cell}`;
      } else if (defect === "wrong cell") {
        await tx`UPDATE public.supplier_cells SET reserved_atoms = CASE WHEN cell = ${grantCell} THEN 37 ELSE 0 END
          WHERE account_id = ${account}::uuid AND currency = 'USD' AND cell IN (${cell}, ${grantCell})`;
      }
    });
    expect(await ledger.auditConservation()).toMatchObject({ ok: false });
    const next = (hold: typeof bad, channel: typeof f.channelA, held: string) => ({
      request_id: hold.requestId,
      failed_attempt_id: hold.attemptId,
      failed_outcome: "FAILED" as const,
      next_attempt_id: crypto.randomUUID(),
      next_account_id: channel.account_id,
      next_channel_id: channel.id,
      next_currency: "USD",
      next_supplier_atoms: "37",
      ...(path === "single" ? { required_customer_atoms: held } : {}),
    });
    const rejectedAttempt = next(bad, f.channelA, "15");
    const readTarget =
      () => db`SELECT h.supplier_lease_id, h.supplier_holds, l.remaining_atoms::text
      FROM public.billing_holds h JOIN public.supplier_leases l ON l.id = h.supplier_lease_id
      WHERE request_id = ${bad.requestId}::uuid`;
    const before = await readTarget();
    const balance = await ledger.getSupplierBalance(account, "USD");
    const [rejected, healthy] = await Promise.all([
      ledger.switchSupplierAttempt(rejectedAttempt),
      ledger.switchSupplierAttempt(next(good, f.channelC, "12")),
    ]);
    expect(rejected).toMatchObject({ ok: false, code: "hold_not_active" });
    expect(healthy).toMatchObject({
      ok: true,
      held_atoms: "12",
      next_cell: good.res.supplier_cell,
    });
    expect(await readTarget()).toEqual(before);
    expect(await ledger.getSupplierBalance(account, "USD")).toEqual(balance);
    await db.begin(async (tx) => {
      await tx`UPDATE public.supplier_leases SET remaining_atoms = 37, cell = ${cell} WHERE id = ${leaseId}::uuid`;
      await tx`UPDATE public.supplier_cells SET reserved_atoms = CASE WHEN cell = ${cell} THEN 37 ELSE 0 END
        WHERE account_id = ${account}::uuid AND currency = 'USD' AND cell IN (${cell}, ${grantCell})`;
    });
    expect(await ledger.switchSupplierAttempt(rejectedAttempt)).toMatchObject({
      ok: true,
      next_cell: cell,
      held_atoms: "15",
    });
    const [after] = await readTarget();
    expect(after).toMatchObject({
      supplier_lease_id: leaseId,
      remaining_atoms: "37",
      supplier_holds: [
        { attempt_id: bad.attemptId, state: "RELEASED" },
        { attempt_id: rejectedAttempt.next_attempt_id, state: "HELD" },
      ],
    });
    expect(await ledger.auditConservation()).toMatchObject({ ok: true });
  }),
);

test("symptom: a malformed supplier attempt aborts other same-amount rebinds in the batch", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const billingAccountId = f.billingAccount.id;
    await f.ledger.creditWallet({
      billing_account_id: billingAccountId,
      currency: "PTS",
      kind: "CASH",
      external_ref: "rebind-batch-shape",
      amount_atoms: "100",
    });
    const acquire = () =>
      acquireChatHold(f.ledger, f, billingAccountId, new Date(Date.now() + 60_000).toISOString(), {
        customer_atoms: "15",
        supplier_atoms: "37",
      });
    const [malformed, healthy] = await Promise.all([acquire(), acquire()]);
    expect(malformed.res).toMatchObject({ ok: true, replayed: false });
    expect(healthy.res).toMatchObject({ ok: true, replayed: false });
    await db`UPDATE public.billing_holds SET supplier_holds = '[null]'::jsonb || supplier_holds
      WHERE request_id = ${malformed.requestId}::uuid`;
    const next = (hold: typeof healthy) => ({
      request_id: hold.requestId,
      failed_attempt_id: hold.attemptId,
      failed_outcome: "FAILED" as const,
      next_attempt_id: crypto.randomUUID(),
      next_account_id: f.accountA.id,
      next_channel_id: f.channelA.id,
      next_currency: "USD",
      next_supplier_atoms: "37",
    });
    const invalid = next(malformed);
    const before = await f.ledger.getSupplierBalance(f.accountA.id, "USD");
    const [rejected, rebound] = await Promise.all([
      f.ledger.switchSupplierAttempt(invalid),
      f.ledger.switchSupplierAttempt(next(healthy)),
    ]);
    expect(rejected).toMatchObject({ ok: false, code: "hold_not_active" });
    expect(rebound).toMatchObject({ ok: true, held_atoms: "15" });
    expect(await f.ledger.getSupplierBalance(f.accountA.id, "USD")).toEqual(before);
    const [stored] =
      await db`SELECT supplier_holds FROM public.billing_holds WHERE request_id = ${malformed.requestId}::uuid`;
    expect(stored?.supplier_holds).toEqual([
      null,
      expect.objectContaining({ attempt_id: malformed.attemptId, state: "HELD" }),
    ]);
    await db`UPDATE public.billing_holds SET supplier_holds = supplier_holds - 0 WHERE request_id = ${malformed.requestId}::uuid`;
    expect(await f.ledger.switchSupplierAttempt(invalid)).toMatchObject({ ok: true });
    expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
  }));

test.each(["deficit", "repair"] as const)(
  "symptom: same-amount rebind skips a concurrent supplier reservation %s",
  (change) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const account = f.accountA.id;
      const billingAccountId = f.billingAccount.id;
      await f.ledger.creditWallet({
        billing_account_id: billingAccountId,
        currency: "PTS",
        kind: "CASH",
        external_ref: "rebind-cell-lock",
        amount_atoms: "100",
      });
      const hold = await acquireChatHold(
        f.ledger,
        f,
        billingAccountId,
        new Date(Date.now() + 60_000).toISOString(),
        {
          customer_atoms: "15",
          supplier_atoms: "37",
        },
      );
      if (!hold.res.ok || hold.res.replayed) throw new Error("Expected a fresh funded hold");
      const cell = hold.res.supplier_cell;
      const initial = change === "deficit" ? 37 : 36;
      const updated = change === "deficit" ? 36 : 37;
      if (change === "repair") {
        await db`UPDATE public.supplier_cells SET reserved_atoms = ${initial}
          WHERE account_id = ${account}::uuid AND currency = 'USD' AND cell = ${cell}`;
      }
      const next = {
        request_id: hold.requestId,
        failed_attempt_id: hold.attemptId,
        failed_outcome: "FAILED" as const,
        next_attempt_id: crypto.randomUUID(),
        next_account_id: account,
        next_channel_id: f.channelA.id,
        next_currency: "USD",
        next_supplier_atoms: "37",
      };
      let switching: ReturnType<typeof f.ledger.switchSupplierAttempt> | undefined;
      try {
        await db.begin(async (tx) => {
          const [blocker] = await tx<
            { pid: number }[]
          >`UPDATE public.supplier_cells SET reserved_atoms = ${updated}
            WHERE account_id = ${account}::uuid AND currency = 'USD' AND cell = ${cell} RETURNING pg_backend_pid() AS pid`;
          if (!blocker) throw new Error("Expected to lock the supplier cell");
          switching = f.ledger.switchSupplierAttempt(next);
          void switching.catch(() => undefined);
          await waitForRebindLock(db, blocker.pid, "the original supplier cell");
        });
      } catch (error) {
        await switching?.catch(() => undefined);
        throw error;
      }
      if (change === "deficit") {
        expect(await switching).toMatchObject({ ok: false, code: "hold_not_active" });
        await db`UPDATE public.supplier_cells SET reserved_atoms = 37
          WHERE account_id = ${account}::uuid AND currency = 'USD' AND cell = ${cell}`;
        expect(await f.ledger.switchSupplierAttempt(next)).toMatchObject({
          ok: true,
          next_cell: cell,
        });
      } else {
        expect(await switching).toMatchObject({ ok: true, next_cell: cell });
      }
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
    }),
);

test.each([
  { action: "model change", nextModel: "backup", nextAtoms: "80" },
  { action: "top-up", nextModel: undefined, nextAtoms: "140" },
] as const)(
  "symptom: $action proceeds with a short wallet allocation",
  ({ nextModel, nextAtoms }) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "switch-funding",
        amount_atoms: "200",
        kind: "CASH",
      });
      const { res, requestId, attemptId } = await acquireChatHold(
        f.ledger,
        f,
        f.billingAccount.id,
        new Date(Date.now() + 60_000).toISOString(),
        { customer_atoms: "100", supplier_atoms: "37" },
      );
      expect(res.ok).toBe(true);
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
      await db`UPDATE public.billing_holds
      SET lot_allocations = jsonb_set(lot_allocations, '{0,amount_atoms}', '"99"'::jsonb)
      WHERE request_id = ${requestId}::uuid`;
      const next = {
        request_id: requestId,
        failed_attempt_id: attemptId,
        failed_outcome: "FAILED" as const,
        next_attempt_id: crypto.randomUUID(),
        ...(nextModel ? { next_model: nextModel } : {}),
        next_account_id: f.accountB.id,
        next_channel_id: f.channelB.id,
        next_currency: "USD",
        next_supplier_atoms: "41",
        required_customer_atoms: nextAtoms,
      };
      expect(await f.ledger.switchSupplierAttempt(next)).toMatchObject({
        ok: false,
        code: "hold_not_active",
      });
      expect(await f.ledger.getWalletWithLots(f.billingAccount.id, "PTS")).toMatchObject({
        available_atoms: "100",
        reserved_atoms: "100",
        lots: [{ available_atoms: "100", reserved_atoms: "100" }],
      });
      expect(await f.ledger.getSupplierBalance(f.accountA.id, "USD")).toMatchObject({
        reserved_atoms: "37",
      });
      expect(await f.ledger.getSupplierBalance(f.accountB.id, "USD")).toMatchObject({
        reserved_atoms: "0",
      });
      const [hold] =
        await db`SELECT model, held_atoms::text, supplier_holds FROM public.billing_holds
      WHERE request_id = ${requestId}::uuid`;
      expect(hold).toMatchObject({
        model: "gpt-4o",
        held_atoms: "100",
        supplier_holds: [{ attempt_id: attemptId, state: "HELD" }],
      });

      await db`UPDATE public.billing_holds
      SET lot_allocations = jsonb_set(lot_allocations, '{0,amount_atoms}', '"100"'::jsonb)
      WHERE request_id = ${requestId}::uuid`;
      expect(await f.ledger.switchSupplierAttempt(next)).toMatchObject({
        ok: true,
        held_atoms: nextAtoms,
      });
      expect(await f.ledger.releaseHold(requestId)).toBe(true);
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    }),
);

test.each([
  { path: "queued", defect: "short-lease" },
  { path: "single", defect: "short-lease" },
  { path: "queued", defect: "short-cell" },
  { path: "single", defect: "short-cell" },
  { path: "queued", defect: "wrong-scope" },
  { path: "single", defect: "wrong-scope" },
] as const)(
  "symptom: $path ambiguous switch transfers an unfunded $defect reservation",
  ({ path, defect }) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "switch-supplier-funding",
        amount_atoms: "200",
        kind: "CASH",
      });
      const expires = new Date(Date.now() + 60_000).toISOString();
      const acquire = () =>
        acquireChatHold(f.ledger, f, f.billingAccount.id, expires, {
          customer_atoms: "15",
          supplier_atoms: "37",
        });
      const bad = await acquire();
      const good = await acquireChatHold(f.ledger, f, f.billingAccount.id, expires, {
        customer_atoms: "15",
        supplier_atoms: "37",
        supplier_account_id: f.accountC.id,
        supplier_channel_id: f.channelC.id,
      });
      if (!bad.res.ok || !good.res.ok) throw new Error("Expected two normally funded holds");
      const badCell = bad.res.supplier_cell;
      const lease = crypto.randomUUID();
      const remaining = defect === "short-lease" ? "36" : "37";
      const leaseAccount = defect === "wrong-scope" ? f.accountC.id : f.accountA.id;
      const leaseCell = defect === "wrong-scope" ? good.res.supplier_cell : badCell;
      await db.begin(async (tx) => {
        await tx`INSERT INTO public.supplier_leases (id, node_id, account_id, currency, cell, remaining_atoms, expires_at)
        VALUES (${lease}::uuid, 'switch-fixture', ${leaseAccount}::uuid, 'USD', ${leaseCell}, ${remaining}::numeric, ${expires})`;
        await tx`UPDATE public.billing_holds SET supplier_lease_id = ${lease}::uuid WHERE request_id = ${bad.requestId}::uuid`;
        if (defect === "short-cell") {
          await tx`UPDATE public.supplier_cells SET reserved_atoms = 36
          WHERE account_id = ${f.accountA.id}::uuid AND currency = 'USD' AND cell = ${badCell}`;
        } else if (defect === "wrong-scope") {
          await tx`UPDATE public.supplier_cells SET reserved_atoms = reserved_atoms + 37
          WHERE account_id = ${leaseAccount}::uuid AND currency = 'USD' AND cell = ${leaseCell}`;
        }
      });
      const next = ({ requestId, attemptId }: typeof bad) => ({
        request_id: requestId,
        failed_attempt_id: attemptId,
        failed_outcome: "UNKNOWN" as const,
        next_attempt_id: crypto.randomUUID(),
        next_account_id: f.accountB.id,
        next_channel_id: f.channelB.id,
        next_currency: "USD",
        next_supplier_atoms: "41",
        ...(path === "single" ? { required_customer_atoms: "15" } : {}),
      });
      const badSwitch = next(bad);
      const goodSwitch = next(good);
      const [rejected, accepted] = await Promise.all([
        f.ledger.switchSupplierAttempt(badSwitch),
        f.ledger.switchSupplierAttempt(goodSwitch),
      ]);
      expect(rejected).toMatchObject({ ok: false, code: "hold_not_active" });
      expect(accepted).toMatchObject({ ok: true, held_atoms: "15" });
      const [hold] = await db`SELECT h.supplier_lease_id, h.supplier_holds, l.remaining_atoms::text
      FROM public.billing_holds h JOIN public.supplier_leases l ON l.id = ${lease}::uuid
      WHERE h.request_id = ${bad.requestId}::uuid`;
      expect(hold).toMatchObject({
        supplier_lease_id: lease,
        remaining_atoms: remaining,
        supplier_holds: [{ attempt_id: bad.attemptId, state: "HELD" }],
      });
      expect(await f.ledger.getSupplierBalance(f.accountB.id, "USD")).toMatchObject({
        reserved_atoms: "41",
      });
      await db.begin(async (tx) => {
        await tx`UPDATE public.supplier_leases SET remaining_atoms = 37, account_id = ${f.accountA.id}::uuid, cell = ${badCell}
        WHERE id = ${lease}::uuid`;
        if (defect === "short-cell") {
          await tx`UPDATE public.supplier_cells SET reserved_atoms = 37
          WHERE account_id = ${f.accountA.id}::uuid AND currency = 'USD' AND cell = ${badCell}`;
        } else if (defect === "wrong-scope") {
          await tx`UPDATE public.supplier_cells SET reserved_atoms = reserved_atoms - 37
          WHERE account_id = ${leaseAccount}::uuid AND currency = 'USD' AND cell = ${leaseCell}`;
        }
      });
      expect(await f.ledger.switchSupplierAttempt(badSwitch)).toMatchObject({ ok: true });
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
      for (const hold of [bad, good]) expect(await f.ledger.releaseHold(hold.requestId)).toBe(true);
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    }),
);

test("symptom: confirmed fallback succeeds after losing the original supplier funding cell", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      external_ref: "lost-supplier-cell",
      amount_atoms: "100",
      kind: "CASH",
    });
    const { res, requestId, attemptId } = await acquireChatHold(
      f.ledger,
      f,
      f.billingAccount.id,
      new Date(Date.now() + 60_000).toISOString(),
      { customer_atoms: "15", supplier_atoms: "37" },
    );
    expect(res.ok).toBe(true);
    await db`UPDATE public.billing_holds
      SET supplier_holds = jsonb_set(supplier_holds, '{0,currency}', '"JPY"'::jsonb)
      WHERE request_id = ${requestId}::uuid`;
    const next = {
      request_id: requestId,
      failed_attempt_id: attemptId,
      failed_outcome: "FAILED" as const,
      next_attempt_id: crypto.randomUUID(),
      next_account_id: f.accountB.id,
      next_channel_id: f.channelB.id,
      next_currency: "USD",
      next_supplier_atoms: "41",
    };
    expect(await f.ledger.switchSupplierAttempt(next)).toMatchObject({
      ok: false,
      code: "hold_not_active",
    });
    const [hold] =
      await db`SELECT supplier_holds FROM public.billing_holds WHERE request_id = ${requestId}::uuid`;
    expect(hold).toMatchObject({
      supplier_holds: [{ attempt_id: attemptId, currency: "JPY", state: "HELD" }],
    });
    expect(await f.ledger.getSupplierBalance(f.accountB.id, "USD")).toMatchObject({
      reserved_atoms: "0",
    });
    await db`UPDATE public.billing_holds
      SET supplier_holds = jsonb_set(supplier_holds, '{0,currency}', '"USD"'::jsonb)
      WHERE request_id = ${requestId}::uuid`;
    expect(await f.ledger.switchSupplierAttempt(next)).toMatchObject({ ok: true });
    expect(await f.ledger.releaseHold(requestId)).toBe(true);
    expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
  }));

test.each(["queued", "single"] as const)(
  "symptom: a second %s ambiguous switch leaves the original attempt without backing",
  (path) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "repeated-ambiguous-switch",
        amount_atoms: "100",
        kind: "CASH",
      });
      const { res, requestId, attemptId } = await acquireChatHold(
        f.ledger,
        f,
        f.billingAccount.id,
        new Date(Date.now() + 60_000).toISOString(),
        { customer_atoms: "15", supplier_atoms: "37" },
      );
      expect(res.ok).toBe(true);
      const next = (failedAttempt: string, channel: typeof f.channelB) => ({
        request_id: requestId,
        failed_attempt_id: failedAttempt,
        failed_outcome: "UNKNOWN" as const,
        next_attempt_id: crypto.randomUUID(),
        next_account_id: channel.account_id,
        next_channel_id: channel.id,
        next_currency: "USD",
        next_supplier_atoms: "41",
        ...(path === "single" ? { required_customer_atoms: "15" } : {}),
      });
      const first = next(attemptId, f.channelB);
      const switched = await f.ledger.switchSupplierAttempt(first);
      if (!switched.ok) throw new Error(`Expected the first switch to succeed: ${switched.code}`);
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
      await db`UPDATE public.supplier_cells SET reserved_atoms = 40
        WHERE account_id = ${f.accountB.id}::uuid AND currency = 'USD' AND cell = ${switched.next_cell}`;
      const second = next(first.next_attempt_id, f.channelC);
      expect(await f.ledger.switchSupplierAttempt(second)).toMatchObject({
        ok: false,
        code: "hold_not_active",
      });
      const [hold] =
        await db`SELECT supplier_lease_id, supplier_holds FROM public.billing_holds WHERE request_id = ${requestId}::uuid`;
      expect(hold).toMatchObject({
        supplier_lease_id: null,
        supplier_holds: [
          { attempt_id: attemptId, state: "UNKNOWN" },
          { attempt_id: first.next_attempt_id, state: "HELD" },
        ],
      });
      expect(await f.ledger.getSupplierBalance(f.accountC.id, "USD")).toMatchObject({
        reserved_atoms: "0",
      });
      await db`UPDATE public.supplier_cells SET reserved_atoms = 41
        WHERE account_id = ${f.accountB.id}::uuid AND currency = 'USD' AND cell = ${switched.next_cell}`;
      expect(await f.ledger.switchSupplierAttempt(second)).toMatchObject({ ok: true });
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
      expect(await f.ledger.releaseHold(requestId)).toBe(true);
    }),
);

test("symptom: two supplier fallbacks retire the still attached wallet lease", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const ledger = createLedgerEngine(db, { leaseIdleReleaseMs: 60_000, leaseTtlMs: 60_000 });
    try {
      await ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "repeated-supplier-fallback",
        amount_atoms: "100000",
        kind: "CASH",
      });
      const expires = new Date(Date.now() + 60_000).toISOString();
      await warmChatLeases(ledger, f, f.billingAccount.id, expires);
      const acquire = () => acquireChatHold(ledger, f, f.billingAccount.id, expires);
      const target = await acquire();
      const bystander = await acquire();
      expect(target.res.ok && bystander.res.ok).toBe(true);
      const [initial] = await db<{ wallet_lease_id: string; supplier_lease_id: string }[]>`
        SELECT wallet_lease_id, supplier_lease_id FROM public.billing_holds WHERE request_id = ${target.requestId}::uuid`;
      expect(initial).toEqual({
        wallet_lease_id: expect.any(String),
        supplier_lease_id: expect.any(String),
      });
      const wallet = await ledger.getWallet(f.billingAccount.id, "PTS");
      if (!wallet) throw new Error("Expected the funded wallet");
      const direct = await acquireChatHold(ledger, f, f.billingAccount.id, expires, {
        idempotency_key: "use-unleased-funds",
        customer_atoms: wallet.available_atoms,
      });
      expect(direct.res.ok).toBe(true);
      expect(await ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
        available_atoms: "0",
      });
      const switchTo = async (failedAttempt: string, channel: typeof f.channelB) => {
        const nextAttempt = crypto.randomUUID();
        expect(
          await ledger.switchSupplierAttempt({
            request_id: target.requestId,
            failed_attempt_id: failedAttempt,
            failed_outcome: "FAILED",
            next_attempt_id: nextAttempt,
            next_account_id: channel.account_id,
            next_channel_id: channel.id,
            next_currency: "USD",
            next_supplier_atoms: "100",
          }),
        ).toMatchObject({ ok: true });
        const [links] = await db`SELECT wallet_lease_id, supplier_lease_id FROM public.billing_holds
          WHERE request_id = ${target.requestId}::uuid`;
        expect(links).toEqual({
          wallet_lease_id: initial?.wallet_lease_id,
          supplier_lease_id: null,
        });
        return nextAttempt;
      };
      const next = await switchTo(target.attemptId, f.channelB);
      const control = await acquire();
      expect(control.res).toMatchObject({ ok: true, held_atoms: "200" });
      await switchTo(next, f.channelC);
      const after = await acquire();
      expect(after.res).toMatchObject({ ok: true, held_atoms: "200" });
      const [afterLinks] =
        await db`SELECT wallet_lease_id FROM public.billing_holds WHERE request_id = ${after.requestId}::uuid`;
      expect(afterLinks).toEqual({ wallet_lease_id: initial?.wallet_lease_id });
      for (const hold of [target, bystander, direct, control, after])
        expect(await ledger.releaseHold(hold.requestId)).toBe(true);
      expect(await ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    } finally {
      await ledger.drain();
    }
  }));
