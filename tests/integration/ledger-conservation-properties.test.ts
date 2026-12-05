import { expect, test } from "bun:test";
import type { SQL } from "bun";
import { createCatalogRepository, createLedgerEngine } from "@gateway/ledger";
import { createConsoleTestHarness } from "./helpers/console-harness.ts";
import { seedFixture, withLedgerDb, acquireChatHold } from "./ledger-fixture.ts";

test("symptom: the conservation endpoint reports success for active supplier leases without a funding cell", async () => {
  const h = await createConsoleTestHarness({ enableWorker: false });
  try {
    const { accessToken } = await h.bootstrapAdmin();
    const created = await h.adminApi<{ id: string }>(
      "POST",
      "/admin/v1/upstream-accounts",
      accessToken,
      {
        name: "Supplier lease audit fixture",
      },
    );
    expect(created.status).toBe(201);
    const accountId = created.data.id;
    const audit = () =>
      h.gatewayInternalApi<{ ok: boolean; reservation_mismatches: number }>(
        "GET",
        "/internal/v1/audit/conservation",
      );
    expect(await audit()).toMatchObject({
      status: 200,
      data: { ok: true, reservation_mismatches: 0 },
    });

    await h.gwDb`
      INSERT INTO public.supplier_leases (id, node_id, account_id, currency, cell, state, expires_at, remaining_atoms, spent_atoms)
      VALUES
        (${crypto.randomUUID()}::uuid, 'audit-fixture', ${accountId}::uuid, 'EUR', 0, 'CLOSED', now(), 0, 0)
    `;
    expect(await audit()).toMatchObject({
      status: 200,
      data: { ok: true, reservation_mismatches: 0 },
    });

    for (const [currency, cell, remaining, spent, mismatches] of [
      ["EUR", 0, "0", "1", 1],
      ["EUR", 0, "4", "0", 1],
      ["EUR", 1, "0", "0", 2],
      ["CNY", 0, "9007199254740993", "17", 3],
    ] as const) {
      await h.gwDb`
        INSERT INTO public.supplier_leases (id, node_id, account_id, currency, cell, state, expires_at, remaining_atoms, spent_atoms)
        VALUES (${crypto.randomUUID()}::uuid, 'audit-fixture', ${accountId}::uuid, ${currency}, ${cell}, 'ACTIVE', now(), ${remaining}::numeric, ${spent}::numeric)
      `;
      expect(await audit()).toMatchObject({
        status: 500,
        data: { ok: false, reservation_mismatches: mismatches },
      });
    }
    expect(await h.gateway.ledger.sweepExpiredLeases()).toBe(0);
    expect(await audit()).toMatchObject({
      status: 500,
      data: { ok: false, reservation_mismatches: 3 },
    });
  } finally {
    await h.close();
  }
});

type Ledger = ReturnType<typeof createLedgerEngine>;
type Fixture = Awaited<ReturnType<typeof seedFixture>>;

function withUnleasedSupplierHold(
  supplierAtoms: string,
  verify: (fixture: {
    db: SQL;
    ledger: Ledger;
    account: Fixture["accountA"];
    otherAccount: Fixture["accountB"];
    fixture: Fixture;
    requestId: string;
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
        external_ref: "conservation-claim-cash",
        amount_atoms: "100",
        kind: "CASH",
      });
      const { res: hold, requestId } = await acquireChatHold(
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
        otherAccount: f.accountB,
        fixture: f,
        requestId,
        cell: hold.supplier_cell,
      });
    } finally {
      await ledger.drain();
    }
  });
}

test.each([
  { state: "HELD", supplierAtoms: "0" },
  { state: "HELD", supplierAtoms: "19" },
  { state: "UNKNOWN", supplierAtoms: "37" },
  { state: "RELEASED", supplierAtoms: "23" },
] as const)(
  "symptom: a $state unleased supply claim of $supplierAtoms atoms passes conservation without its funding cell",
  ({ state, supplierAtoms }) =>
    withUnleasedSupplierHold(supplierAtoms, async ({ db, ledger, account, requestId, cell }) => {
      if (state === "UNKNOWN") expect(await ledger.markUnknown(requestId)).toBe(true);
      if (state === "RELEASED") expect(await ledger.releaseHold(requestId, "CUSTOMER")).toBe(true);
      expect(await ledger.auditConservation()).toMatchObject({
        ok: true,
        reservation_mismatches: 0,
      });

      await db.begin(async (tx) => {
        await tx`
          UPDATE public.billing_holds
          SET supplier_holds = jsonb_set(supplier_holds, '{0,currency}', to_jsonb('JPY'::text))
          WHERE request_id = ${requestId}::uuid
        `;
        await tx`
          UPDATE public.supplier_cells SET reserved_atoms = reserved_atoms - ${supplierAtoms}::numeric
          WHERE account_id = ${account.id}::uuid AND currency = 'USD' AND cell = ${cell}
        `;
      });
      expect(await ledger.auditConservation()).toMatchObject({
        ok: false,
        reservation_mismatches: 1,
        supplier_ledger_mismatches: 0,
        open_holds: state === "HELD" ? 1 : 0,
        unknown_holds: state === "UNKNOWN" ? 1 : 0,
      });
      await db`
        INSERT INTO public.supplier_leases (id, node_id, account_id, currency, cell, expires_at, remaining_atoms)
        VALUES (${crypto.randomUUID()}::uuid, 'audit-fixture', ${account.id}::uuid, 'JPY', ${cell}, now(), 3)
      `;
      expect(await ledger.auditConservation()).toMatchObject({
        ok: false,
        reservation_mismatches: 1,
      });
    }),
);

test.each(["account_id", "currency", "cell"] as const)(
  "symptom: a funded supplier lease hides an attached claim with the wrong %s",
  (field) =>
    withUnleasedSupplierHold(
      "19",
      async ({ db, ledger, account, otherAccount, requestId, cell }) => {
        const leaseId = crypto.randomUUID();
        await db.begin(async (tx) => {
          await tx`
          INSERT INTO public.supplier_leases (id, node_id, account_id, currency, cell, expires_at, remaining_atoms)
          VALUES (${leaseId}::uuid, 'audit-fixture', ${account.id}::uuid, 'USD', ${cell}, now(), 19)
        `;
          await tx`
          UPDATE public.billing_holds
          SET supplier_lease_id = ${leaseId}::uuid,
            supplier_holds = jsonb_set(supplier_holds, '{0,account_id}', to_jsonb(${account.id.toUpperCase()}::text))
          WHERE request_id = ${requestId}::uuid
        `;
        });
        expect(await ledger.auditConservation()).toMatchObject({
          ok: true,
          reservation_mismatches: 0,
        });

        const mismatched = { account_id: otherAccount.id, currency: "JPY", cell: (cell + 1) % 16 };
        await db`
        UPDATE public.billing_holds
        SET supplier_holds = jsonb_set(supplier_holds, ${["0", field]}::text[], ${JSON.stringify(mismatched[field])}::jsonb)
        WHERE request_id = ${requestId}::uuid
      `;
        expect(await ledger.auditConservation()).toMatchObject({
          ok: false,
          reservation_mismatches: 1,
          supplier_ledger_mismatches: 0,
          open_holds: 1,
        });
        expect(await ledger.sweepExpiredLeases()).toBe(0);
        const [stillLinked] = await db<{ supplier_lease_id: string }[]>`
          SELECT supplier_lease_id::text FROM public.billing_holds WHERE request_id = ${requestId}::uuid
        `;
        expect(stillLinked?.supplier_lease_id).toBe(leaseId);
        await db`UPDATE public.billing_holds SET expires_at = now() WHERE request_id = ${requestId}::uuid`;
        expect(await ledger.sweepTimedOutHolds(1)).toBe(0);
      },
    ),
);

test.each(["direct", "leased", "customer released"] as const)(
  "symptom: an integral JSON decimal cell interrupts or falsely fails conservation for a %s supplier claim",
  (source) =>
    withUnleasedSupplierHold("19", async ({ db, ledger, account, requestId, cell }) => {
      if (source === "leased") {
        const leaseId = crypto.randomUUID();
        await db.begin(async (tx) => {
          await tx`INSERT INTO public.supplier_leases (id, node_id, account_id, currency, cell, expires_at, remaining_atoms)
            VALUES (${leaseId}::uuid, 'audit-decimal-cell', ${account.id}::uuid, 'USD', ${cell}, now(), 19)`;
          await tx`UPDATE public.billing_holds SET supplier_lease_id = ${leaseId}::uuid WHERE request_id = ${requestId}::uuid`;
        });
      } else if (source === "customer released") {
        expect(await ledger.releaseHold(requestId, "CUSTOMER")).toBe(true);
      }
      expect(await ledger.auditConservation()).toMatchObject({
        ok: true,
        reservation_mismatches: 0,
      });
      for (const rawCell of [`${cell}.0`, JSON.stringify(String(cell))]) {
        await db`UPDATE public.billing_holds
          SET supplier_holds = jsonb_set(supplier_holds, '{0,cell}', ${rawCell}::text::jsonb)
          WHERE request_id = ${requestId}::uuid`;
        expect(await ledger.auditConservation(), `cell ${rawCell}`).toMatchObject({
          ok: true,
          reservation_mismatches: 0,
        });
      }
      await db`UPDATE public.supplier_cells SET reserved_atoms = 18
        WHERE account_id = ${account.id}::uuid AND currency = 'USD' AND cell = ${cell}`;
      expect(await ledger.auditConservation()).toMatchObject({
        ok: false,
        reservation_mismatches: 1,
      });
    }),
);

test.each([
  ["account_id", '"not-a-uuid"'],
  ["cell", "15.5"],
  ["cell", "1e30"],
  ["cell", '"01"'],
  ["currency", '["USD"]'],
  ["held_atoms", '"not-a-number"'],
  ["held_atoms", "0"],
  ["held_atoms", "null"],
  ["state", '["HELD"]'],
] as const)(
  "symptom: malformed supplier %s value %s hides a zero-atom claim defect or interrupts conservation",
  (field, value) =>
    withUnleasedSupplierHold("0", async ({ db, ledger, requestId }) => {
      const [before] = await db<{ attempts: string }[]>`SELECT supplier_holds::text AS attempts
        FROM public.billing_holds WHERE request_id = ${requestId}::uuid`;
      if (!before) throw new Error("Expected the original supplier hold");
      expect(await ledger.auditConservation()).toMatchObject({
        ok: true,
        reservation_mismatches: 0,
      });
      await db`UPDATE public.billing_holds
        SET supplier_holds = jsonb_set(supplier_holds, ${["0", field]}::text[], ${value}::text::jsonb)
        WHERE request_id = ${requestId}::uuid`;
      expect(await ledger.auditConservation()).toMatchObject({
        ok: false,
        reservation_mismatches: 1,
        supplier_ledger_mismatches: 0,
      });
      await db`UPDATE public.billing_holds SET supplier_holds = ${before.attempts}::text::jsonb
        WHERE request_id = ${requestId}::uuid`;
      expect(await ledger.auditConservation()).toMatchObject({
        ok: true,
        reservation_mismatches: 0,
      });
    }),
);

test("symptom: a malformed sibling claim masks an independently overcommitted supplier lease", () =>
  withUnleasedSupplierHold("19", async ({ db, ledger, account, requestId, cell }) => {
    const leaseId = crypto.randomUUID();
    await db.begin(async (tx) => {
      await tx`INSERT INTO public.supplier_leases (id, node_id, account_id, currency, cell, expires_at, remaining_atoms)
        VALUES (${leaseId}::uuid, 'audit-claim-siblings', ${account.id}::uuid, 'USD', ${cell}, now(), 18)`;
      await tx`UPDATE public.billing_holds SET supplier_lease_id = ${leaseId}::uuid
        WHERE request_id = ${requestId}::uuid`;
      await tx`UPDATE public.supplier_cells SET reserved_atoms = 18
        WHERE account_id = ${account.id}::uuid AND currency = 'USD' AND cell = ${cell}`;
    });
    expect(await ledger.auditConservation()).toMatchObject({
      ok: false,
      reservation_mismatches: 1,
    });
    await db`UPDATE public.billing_holds SET supplier_holds = supplier_holds || jsonb_build_array(
      supplier_holds->0 || jsonb_build_object('attempt_id', ${crypto.randomUUID()}::text, 'currency', 'JPY', 'held_atoms', '0'))
      WHERE request_id = ${requestId}::uuid`;
    expect(await ledger.auditConservation()).toMatchObject({
      ok: false,
      reservation_mismatches: 2,
    });
    await db`UPDATE public.billing_holds SET supplier_holds = jsonb_set(supplier_holds, '{1,currency}', '"USD"'::jsonb)
      WHERE request_id = ${requestId}::uuid`;
    expect(await ledger.auditConservation()).toMatchObject({
      ok: false,
      reservation_mismatches: 1,
    });
  }));

test.each([
  ["ACTIVE", "UNKNOWN"],
  ["CLOSED", "UNKNOWN"],
  ["ACTIVE", "HELD"],
  ["CLOSED", null],
] as const)(
  "symptom: a released customer hold hides a %s supplier lease link with attempt state %s",
  (leaseState, attemptState) =>
    withUnleasedSupplierHold("19", async ({ db, ledger, account, requestId, cell }) => {
      expect(await ledger.releaseHold(requestId, "CUSTOMER")).toBe(true);
      expect(await ledger.auditConservation()).toMatchObject({
        ok: true,
        reservation_mismatches: 0,
      });
      const leaseId = crypto.randomUUID();
      const remaining = leaseState === "ACTIVE" ? 19 : 0;
      await db.begin(async (tx) => {
        await tx`INSERT INTO public.supplier_leases (id, node_id, account_id, currency, cell, expires_at, state, remaining_atoms)
          VALUES (${leaseId}::uuid, 'audit-terminal-link', ${account.id}::uuid, 'USD', ${cell}, now(), ${leaseState}, ${remaining})`;
        await tx`UPDATE public.supplier_cells SET reserved_atoms = ${remaining}
          WHERE account_id = ${account.id}::uuid AND currency = 'USD' AND cell = ${cell}`;
        await tx`UPDATE public.billing_holds SET supplier_lease_id = ${leaseId}::uuid,
          supplier_holds = CASE WHEN ${attemptState}::text IS NULL THEN supplier_holds #- '{0,state}'
            ELSE jsonb_set(supplier_holds, '{0,state}', to_jsonb(${attemptState}::text)) END
          WHERE request_id = ${requestId}::uuid`;
      });
      expect(await ledger.auditConservation()).toMatchObject({
        ok: false,
        reservation_mismatches: 1,
        supplier_ledger_mismatches: 0,
      });
    }),
);

test.each(["HELD", "UNKNOWN"] as const)(
  "symptom: a %s wallet claim passes conservation when its reservation moves to a different lot",
  (state) =>
    withUnleasedSupplierHold("19", async ({ db, ledger, requestId }) => {
      const [hold] = await db<{ billing_account_id: string; lot_id: string; amount: string }[]>`
        SELECT billing_account_id, lot_allocations->0->>'lot_id' AS lot_id,
          lot_allocations->0->>'amount_atoms' AS amount
        FROM public.billing_holds WHERE request_id = ${requestId}::uuid
      `;
      if (!hold) throw new Error("Expected the original hold");
      expect(hold.amount).toBe("15");
      const credit = await ledger.creditWallet({
        billing_account_id: hold.billing_account_id,
        currency: "PTS",
        external_ref: "conservation-other-cash",
        amount_atoms: "100",
        kind: "CASH",
      });
      if (state === "UNKNOWN") expect(await ledger.markUnknown(requestId)).toBe(true);
      expect(await ledger.auditConservation()).toMatchObject({ ok: true, broken_lots: 0 });
      await db`
        UPDATE public.wallet_lots l
        SET reserved_atoms = l.reserved_atoms + delta.atoms,
          available_atoms = l.available_atoms - delta.atoms
        FROM (VALUES (${hold.lot_id}::uuid, -15), (${credit.lot_id}::uuid, 15)) AS delta(id, atoms)
        WHERE l.id = delta.id
      `;
      expect(await ledger.auditConservation()).toMatchObject({
        ok: false,
        broken_lots: 2,
        wallet_mismatches: 0,
        reservation_mismatches: 0,
        customer_ledger_mismatches: 0,
      });
    }),
);

test.each([-1, 1])(
  "symptom: offsetting %i-atom allocation errors on two holds pass conservation",
  (delta) =>
    withUnleasedSupplierHold("19", async ({ db, ledger, fixture, requestId }) => {
      const [first] = await db<{ lot_id: string }[]>`
        SELECT lot_allocations->0->>'lot_id' AS lot_id
        FROM public.billing_holds WHERE request_id = ${requestId}::uuid
      `;
      if (!first) throw new Error("Expected the original hold");
      const { res, requestId: other } = await acquireChatHold(
        ledger,
        fixture,
        fixture.billingAccount.id,
        new Date(Date.now() + 60_000).toISOString(),
        { customer_atoms: "7", supplier_atoms: "1" },
      );
      expect(res.ok).toBe(true);
      expect(await ledger.auditConservation()).toMatchObject({ ok: true, broken_lots: 0 });
      const changed = await db`
        UPDATE public.billing_holds h
        SET lot_allocations = jsonb_set(h.lot_allocations, '{0,amount_atoms}',
          to_jsonb((h.held_atoms + change.atoms)::text))
        FROM (VALUES (${requestId}::uuid, ${delta}::int), (${other}::uuid, ${-delta}::int)) AS change(id, atoms)
        WHERE h.request_id = change.id AND h.lot_allocations->0->>'lot_id' = ${first.lot_id}
        RETURNING h.request_id
      `;
      expect(changed).toHaveLength(2);
      expect(await ledger.auditConservation()).toMatchObject({
        ok: false,
        broken_lots: 0,
        wallet_mismatches: 0,
        reservation_mismatches: 2,
      });
    }),
);

test.each(["hold", "lease"] as const)(
  "symptom: malformed lot allocations on a %s hide defects or interrupt the audit",
  (source) =>
    withUnleasedSupplierHold("19", async ({ db, ledger, requestId }) => {
      const leaseId = crypto.randomUUID();
      if (source === "lease") {
        await db.begin(async (tx) => {
          await tx`
            INSERT INTO public.wallet_leases (id, node_id, wallet_id, currency, expires_at, remaining_atoms, lot_allocations)
            SELECT ${leaseId}::uuid, 'audit-fixture', wallet_id, 'PTS', now(), held_atoms, lot_allocations
            FROM public.billing_holds WHERE request_id = ${requestId}::uuid
          `;
          await tx`
            UPDATE public.billing_holds SET wallet_lease_id = ${leaseId}::uuid, lot_allocations = '[]'::jsonb
            WHERE request_id = ${requestId}::uuid
          `;
        });
      }
      expect(await ledger.auditConservation()).toMatchObject({ ok: true, broken_lots: 0 });
      const [hold] = await db<{ lot_id: string }[]>`
        SELECT (CASE WHEN h.wallet_lease_id IS NULL THEN h.lot_allocations ELSE l.lot_allocations END)->0->>'lot_id' AS lot_id
        FROM public.billing_holds h LEFT JOIN public.wallet_leases l ON l.id = h.wallet_lease_id
        WHERE h.request_id = ${requestId}::uuid
      `;
      if (!hold) throw new Error("Expected the original hold");
      const table = source === "lease" ? db`public.wallet_leases` : db`public.billing_holds`;
      const key =
        source === "lease" ? db`id = ${leaseId}::uuid` : db`request_id = ${requestId}::uuid`;
      const invalid = [
        { lot_id: hold.lot_id },
        { lot_id: "invalid-lot-id", amount_atoms: "0" },
        { lot_id: hold.lot_id.replaceAll("-", ""), amount_atoms: "0" },
        { lot_id: hold.lot_id, amount_atoms: "not-an-integer" },
        { lot_id: hold.lot_id, amount_atoms: 0 },
      ];
      for (const [position, entry] of invalid.entries()) {
        await db`UPDATE ${table} SET lot_allocations = lot_allocations || ${[entry]}::jsonb WHERE ${key}`;
        expect(await ledger.auditConservation()).toMatchObject({
          ok: false,
          broken_lots: position + 1,
          reservation_mismatches: 0,
          unbalanced_journals: 0,
          customer_ledger_mismatches: 0,
        });
      }
      if (source === "lease") {
        const idle = crypto.randomUUID();
        await db`
          INSERT INTO public.wallet_leases (id, node_id, wallet_id, currency, expires_at, remaining_atoms)
          SELECT ${idle}::uuid, 'audit-fixture', wallet_id, currency, now(), 0
          FROM public.wallet_leases WHERE id = ${leaseId}::uuid
        `;
        await db`UPDATE public.billing_holds SET expires_at = now() WHERE request_id = ${requestId}::uuid`;
        expect(await ledger.sweepTimedOutHolds(1)).toBe(0);
        expect(await ledger.sweepExpiredLeases(1)).toBe(0);
        expect(await ledger.sweepExpiredLeases(1)).toBe(1);
        const [states] = await db`
          SELECT h.state AS hold, l.state AS invalid_lease, i.state AS idle_lease
          FROM public.billing_holds h JOIN public.wallet_leases l ON l.id = h.wallet_lease_id
          JOIN public.wallet_leases i ON i.id = ${idle}::uuid WHERE h.request_id = ${requestId}::uuid
        `;
        expect(states).toEqual({ hold: "HELD", invalid_lease: "ACTIVE", idle_lease: "CLOSED" });
      }
    }),
);

test("symptom: an active wallet lease hides an attached hold owned by another wallet", () =>
  withUnleasedSupplierHold("19", async ({ db, ledger, requestId }) => {
    const otherAccount = await createCatalogRepository(db).upsertBillingAccount({
      name: "Other wallet for audit fixture",
      currency: "PTS",
      rpm: 30,
      tpm: 1000,
      concurrency: 2,
    });
    const otherWallet = await ledger.creditWallet({
      billing_account_id: otherAccount.id,
      currency: "PTS",
      external_ref: "unrelated-audit-wallet",
      amount_atoms: "90",
      kind: "CASH",
    });
    const leaseId = crypto.randomUUID();
    await db.begin(async (tx) => {
      await tx`
        INSERT INTO public.wallet_leases (id, node_id, wallet_id, currency, expires_at, remaining_atoms, lot_allocations)
        SELECT ${leaseId}::uuid, 'audit-fixture', wallet_id, 'PTS', now(), held_atoms, lot_allocations
        FROM public.billing_holds WHERE request_id = ${requestId}::uuid
      `;
      await tx`
        UPDATE public.billing_holds SET wallet_lease_id = ${leaseId}::uuid, lot_allocations = '[]'::jsonb
        WHERE request_id = ${requestId}::uuid
      `;
    });
    expect(await ledger.auditConservation()).toMatchObject({ ok: true, reservation_mismatches: 0 });
    await db`
      UPDATE public.billing_holds SET wallet_id = ${otherWallet.wallet_id}::uuid
      WHERE request_id = ${requestId}::uuid
    `;
    expect(await ledger.auditConservation()).toMatchObject({
      ok: false,
      reservation_mismatches: 1,
      wallet_mismatches: 0,
      open_holds: 1,
    });
    expect(await ledger.sweepExpiredLeases()).toBe(0);
    const [stillLinked] = await db<{ wallet_lease_id: string }[]>`
      SELECT wallet_lease_id::text FROM public.billing_holds WHERE request_id = ${requestId}::uuid
    `;
    expect(stillLinked?.wallet_lease_id).toBe(leaseId);
    await db`UPDATE public.billing_holds SET expires_at = now() WHERE request_id = ${requestId}::uuid`;
    expect(await ledger.sweepTimedOutHolds(1)).toBe(0);
  }));

test("symptom: an expired lease with a missing spent lot throws before younger leases can close", () =>
  withUnleasedSupplierHold("19", async ({ db, ledger, requestId }) => {
    const broken = crypto.randomUUID();
    const idle = crypto.randomUUID();
    await db`
      INSERT INTO public.wallet_leases (id, node_id, wallet_id, currency, expires_at, remaining_atoms, spent_atoms, spent_lot_id)
      SELECT v.id, 'expiry-fixture', h.wallet_id, 'PTS', now() - v.age, 0, v.spent, v.lot_id
      FROM public.billing_holds h
      CROSS JOIN (VALUES
        (${broken}::uuid, interval '2 seconds', 1, ${crypto.randomUUID()}::uuid),
        (${idle}::uuid, interval '1 second', 0, NULL::uuid)
      ) AS v(id, age, spent, lot_id)
      WHERE h.request_id = ${requestId}::uuid
    `;
    const visibleDefect = await ledger.auditConservation();
    expect(visibleDefect.ok).toBe(false);
    expect(visibleDefect.broken_lots).toBeGreaterThan(0);
    expect(await ledger.sweepExpiredLeases(1)).toBe(0);
    expect(await ledger.sweepExpiredLeases(1)).toBe(1);
    const leases = await db<{ id: string; state: string; spent_atoms: string }[]>`
      SELECT id::text, state, spent_atoms::text FROM public.wallet_leases WHERE id IN (${broken}::uuid, ${idle}::uuid)
    `;
    expect(leases).toHaveLength(2);
    expect(leases).toContainEqual({ id: broken, state: "ACTIVE", spent_atoms: "1" });
    expect(leases).toContainEqual({ id: idle, state: "CLOSED", spent_atoms: "0" });
  }));

test("symptom: timeout detaches a wallet hold into a missing funding lot", () =>
  withUnleasedSupplierHold("19", async ({ db, ledger, requestId }) => {
    const leaseId = crypto.randomUUID();
    const missingLot = crypto.randomUUID();
    await db.begin(async (tx) => {
      await tx`
        INSERT INTO public.wallet_leases (id, node_id, wallet_id, currency, expires_at, remaining_atoms, lot_allocations)
        SELECT ${leaseId}::uuid, 'expiry-fixture', wallet_id, 'PTS', now(), held_atoms,
          jsonb_build_array(jsonb_build_object('lot_id', ${missingLot}::text, 'amount_atoms', held_atoms::text))
        FROM public.billing_holds WHERE request_id = ${requestId}::uuid
      `;
      await tx`
        UPDATE public.billing_holds SET wallet_lease_id = ${leaseId}::uuid, lot_allocations = '[]'::jsonb, expires_at = now()
        WHERE request_id = ${requestId}::uuid
      `;
    });
    expect(await ledger.sweepTimedOutHolds(1)).toBe(0);
    expect(await ledger.sweepExpiredLeases(1)).toBe(0);
    const [held] = await db<{ state: string; wallet_lease_id: string }[]>`
      SELECT state, wallet_lease_id::text FROM public.billing_holds WHERE request_id = ${requestId}::uuid
    `;
    expect(held).toEqual({ state: "HELD", wallet_lease_id: leaseId });
    expect(await ledger.auditConservation()).toMatchObject({ ok: false, broken_lots: 2 });
  }));

test("symptom: older unbacked holds permanently starve the next funded timeout", () =>
  withUnleasedSupplierHold("19", async ({ db, ledger, requestId }) => {
    const leaseId = crypto.randomUUID();
    const missingLease = crypto.randomUUID();
    await db.begin(async (tx) => {
      await tx`
        INSERT INTO public.wallet_leases (id, node_id, wallet_id, currency, expires_at, remaining_atoms, lot_allocations)
        SELECT ${leaseId}::uuid, 'timeout-fixture', wallet_id, 'PTS', now() + interval '1 minute', held_atoms, lot_allocations
        FROM public.billing_holds WHERE request_id = ${requestId}::uuid
      `;
      await tx`
        UPDATE public.billing_holds SET wallet_lease_id = ${leaseId}::uuid, lot_allocations = '[]'::jsonb,
          expires_at = now() - interval '1 second' WHERE request_id = ${requestId}::uuid
      `;
      await tx`
        INSERT INTO public.billing_holds (request_id, billing_account_id, wallet_id, operation, model, fingerprint, held_atoms, expires_at, wallet_lease_id)
        SELECT gen_random_uuid(), h.billing_account_id, h.wallet_id, h.operation, h.model, '', 0,
          now() - interval '2 seconds', ${missingLease}::uuid
        FROM public.billing_holds h CROSS JOIN generate_series(1, 200)
        WHERE h.request_id = ${requestId}::uuid
      `;
    });
    expect(await ledger.sweepTimedOutHolds(1)).toBe(0);
    let swept = 0;
    for (let page = 0; page < 4 && swept === 0; page++) {
      swept = await ledger.sweepTimedOutHolds(1);
    }
    expect(swept).toBe(1);
    const [healthy] = await db<{ state: string; wallet_lease_id: string | null }[]>`
      SELECT state, wallet_lease_id::text FROM public.billing_holds WHERE request_id = ${requestId}::uuid
    `;
    expect(healthy).toEqual({ state: "UNKNOWN", wallet_lease_id: null });
    const [corrupt] = await db<{ remaining: number }[]>`
      SELECT count(*)::int AS remaining FROM public.billing_holds
      WHERE wallet_lease_id = ${missingLease}::uuid AND state = 'HELD'
    `;
    expect(corrupt?.remaining).toBe(200);
  }));

test("symptom: the timeout sweeper detaches an open supplier claim while its funding cell is locked", () =>
  withUnleasedSupplierHold("19", async ({ db, ledger, account, requestId, cell }) => {
    const leaseId = crypto.randomUUID();
    await db.begin(async (tx) => {
      await tx`
        INSERT INTO public.supplier_leases (id, node_id, account_id, currency, cell, expires_at, remaining_atoms)
        VALUES (${leaseId}::uuid, 'timeout-fixture', ${account.id}::uuid, 'USD', ${cell}, now() + interval '1 minute', 19)
      `;
      await tx`
        UPDATE public.billing_holds SET supplier_lease_id = ${leaseId}::uuid, expires_at = now()
        WHERE request_id = ${requestId}::uuid
      `;
    });
    await db.begin(async (tx) => {
      await tx`
        SELECT cell FROM public.supplier_cells WHERE account_id = ${account.id}::uuid AND currency = 'USD' AND cell = ${cell}
        FOR NO KEY UPDATE
      `;
      expect(await ledger.sweepTimedOutHolds(1)).toBe(0);
    });
    expect(await ledger.sweepTimedOutHolds(1)).toBe(1);
    const [hold] = await db<{ state: string; supplier_lease_id: string | null }[]>`
      SELECT state, supplier_lease_id::text FROM public.billing_holds WHERE request_id = ${requestId}::uuid
    `;
    expect(hold).toEqual({ state: "UNKNOWN", supplier_lease_id: null });
    expect(await ledger.auditConservation()).toMatchObject({ ok: true, reservation_mismatches: 0 });
  }));
