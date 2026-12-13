import { expect, test } from "bun:test";
import { migrate } from "@gateway/ledger";
import { acquireChatHold, makeChatCommit, seedFixture, withLedgerDb } from "./ledger-fixture.ts";

const directActions = [
  "release",
  "settle",
  "reconcile",
  "confirmed switch",
  "ambiguous switch",
  "batched rebind",
  "single rebind",
] as const;

test("symptom: expiry releases an individually backed lease at the expense of a neighboring lease", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const expired = crypto.randomUUID();
    const current = crypto.randomUUID();
    const accountId = f.accountA.id;
    await db.begin(async (tx) => {
      await tx`INSERT INTO public.supplier_leases (id, node_id, account_id, currency, cell, remaining_atoms, expires_at)
        VALUES (${expired}::uuid, 'expiry-fixture', ${accountId}::uuid, 'USD', 0, 80, now() - interval '1 minute'),
          (${current}::uuid, 'current-fixture', ${accountId}::uuid, 'USD', 0, 80, now() + interval '1 minute')`;
      await tx`UPDATE public.supplier_cells SET reserved_atoms = 159
        WHERE account_id = ${accountId}::uuid AND currency = 'USD' AND cell = 0`;
    });
    expect(await f.ledger.auditConservation()).toMatchObject({
      ok: false,
      reservation_mismatches: 1,
    });
    expect(await f.ledger.sweepExpiredLeases()).toBe(0);
    const leases = () => db`SELECT id, state, remaining_atoms::text FROM public.supplier_leases
      WHERE id IN (${expired}::uuid, ${current}::uuid)`;
    expect(await leases()).toEqual(
      expect.arrayContaining([
        { id: expired, state: "ACTIVE", remaining_atoms: "80" },
        { id: current, state: "ACTIVE", remaining_atoms: "80" },
      ]),
    );
    expect(await f.ledger.getSupplierBalance(accountId, "USD")).toMatchObject({
      reserved_atoms: "159",
    });
    await db`UPDATE public.supplier_cells SET reserved_atoms = 160
      WHERE account_id = ${accountId}::uuid AND currency = 'USD' AND cell = 0`;
    expect(await f.ledger.sweepExpiredLeases()).toBe(1);
    expect(await leases()).toEqual(
      expect.arrayContaining([
        { id: expired, state: "CLOSED", remaining_atoms: "0" },
        { id: current, state: "ACTIVE", remaining_atoms: "80" },
      ]),
    );
    expect(await f.ledger.getSupplierBalance(accountId, "USD")).toMatchObject({
      reserved_atoms: "80",
    });
    expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
  }));

test.each(
  directActions.flatMap((action) =>
    (
      ["lease", "open hold", "released customer hold", "hold with both cell encodings"] as const
    ).map((neighbor) => [action, neighbor] as const),
  ),
)("symptom: direct %s consumes a reserve shared with a neighboring %s", (action, neighbor) =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      kind: "CASH",
      external_ref: "direct-shared-cell",
      amount_atoms: "200",
    });
    const expires = new Date(Date.now() + 60_000).toISOString();
    const [{ res, requestId, attemptId }, peer] = await Promise.all([
      acquireChatHold(f.ledger, f, f.billingAccount.id, expires, {
        attempt_id: "00000000-0000-4000-8000-000000000000",
        customer_atoms: "15",
        supplier_atoms: "37",
      }),
      neighbor === "lease"
        ? null
        : acquireChatHold(f.ledger, f, f.billingAccount.id, expires, {
            attempt_id: "00000000-0000-4000-8000-000000000013",
            customer_atoms: "12",
            supplier_atoms: "80",
          }),
    ]);
    if (!res.ok) throw new Error(`Expected a funded hold: ${res.code}`);
    const account = f.accountA.id;
    const cell = res.supplier_cell;
    if (action === "reconcile") expect(await f.ledger.markUnknown(requestId)).toBe(true);
    if (neighbor === "lease") {
      await db`INSERT INTO public.supplier_leases (id, node_id, account_id, currency, cell, remaining_atoms, expires_at)
        VALUES (${crypto.randomUUID()}::uuid, 'shared-fixture', ${account}::uuid, 'USD', ${cell}, 80, ${expires})`;
    } else if (peer) {
      expect(peer.res).toMatchObject({ ok: true, supplier_cell: cell });
      if (neighbor === "released customer hold") {
        expect(await f.ledger.releaseHold(peer.requestId, "CUSTOMER")).toBe(true);
        await db`UPDATE public.billing_holds SET supplier_holds = jsonb_set(
            jsonb_set(supplier_holds, '{0,account_id}', to_jsonb(upper(supplier_holds->0->>'account_id'))),
            '{0,cell}', to_jsonb(supplier_holds->0->>'cell')) WHERE request_id = ${peer.requestId}::uuid`;
      } else if (neighbor === "hold with both cell encodings") {
        await db`UPDATE public.billing_holds SET supplier_holds = jsonb_build_array(
          (supplier_holds->0) || jsonb_build_object('state', 'UNKNOWN', 'held_atoms', '31',
            'cell', (supplier_holds->0->>'cell'), 'attempt_id', ${crypto.randomUUID()}::uuid),
          (supplier_holds->0) || jsonb_build_object('held_atoms', '49')
        ) WHERE request_id = ${peer.requestId}::uuid`;
      }
    }
    await db`UPDATE public.supplier_cells SET reserved_atoms = 116
        WHERE account_id = ${account}::uuid AND currency = 'USD' AND cell = ${cell}`;
    expect(await f.ledger.auditConservation()).toMatchObject({
      ok: false,
      reservation_mismatches: 1,
    });
    const wallet = await f.ledger.getWallet(f.billingAccount.id, "PTS");
    const terminal = makeChatCommit(f, requestId, attemptId, f.billingAccount.id, "6", "4");
    const reconciliation = {
      request_id: requestId,
      attempt_id: attemptId,
      action: "SETTLE" as const,
      supplier_cost_atoms: "5",
      evidence_ref: "funding-fixture",
      reason: "Final supplier amount",
      actor: "fixture",
    };
    const rebind = action === "batched rebind" || action === "single rebind";
    const fallback = {
      request_id: requestId,
      failed_attempt_id: attemptId,
      failed_outcome:
        rebind || action === "confirmed switch" ? ("FAILED" as const) : ("UNKNOWN" as const),
      next_attempt_id: crypto.randomUUID(),
      next_account_id: rebind ? account : f.accountB.id,
      next_channel_id: rebind ? f.channelA.id : f.channelB.id,
      next_currency: "USD",
      next_supplier_atoms: rebind ? "37" : "41",
      ...(action === "single rebind" ? { required_customer_atoms: "15" } : {}),
    };
    if (action === "release") {
      await expect(f.ledger.releaseHold(requestId)).rejects.toThrow("Supplier funding");
    } else if (action === "settle") {
      expect(await f.ledger.commitTerminal(terminal)).toMatchObject({
        ok: false,
        code: "invalid_state",
      });
    } else if (action === "reconcile") {
      expect(await f.ledger.resolveSupplierAttempt(reconciliation)).toMatchObject({
        ok: false,
        code: "supplier_attempt_conflict",
      });
    } else {
      expect(await f.ledger.switchSupplierAttempt(fallback)).toMatchObject({
        ok: false,
        code: "hold_not_active",
      });
      expect(await f.ledger.getSupplierBalance(f.accountB.id, "USD")).toMatchObject({
        reserved_atoms: "0",
      });
    }
    expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toEqual(wallet);
    expect(await f.ledger.getSupplierBalance(account, "USD")).toMatchObject({
      reserved_atoms: "116",
      spent_atoms: "0",
    });
    const [hold] =
      await db`SELECT state, supplier_lease_id, supplier_holds->0->>'attempt_id' AS attempt_id,
        jsonb_array_length(supplier_holds) AS attempts FROM public.billing_holds WHERE request_id = ${requestId}::uuid`;
    expect(hold).toEqual({
      state: action === "reconcile" ? "UNKNOWN" : "HELD",
      supplier_lease_id: null,
      attempt_id: attemptId,
      attempts: 1,
    });
    await db`UPDATE public.supplier_cells SET reserved_atoms = 117
      WHERE account_id = ${account}::uuid AND currency = 'USD' AND cell = ${cell}`;
    if (action === "release") {
      expect(await f.ledger.releaseHold(requestId)).toBe(true);
    } else if (action === "settle") {
      expect(await f.ledger.commitTerminal(terminal)).toMatchObject({
        ok: true,
        customer_atoms: "10",
        supplier_cost_atoms: "5",
      });
    } else if (action === "reconcile") {
      expect(await f.ledger.resolveSupplierAttempt(reconciliation)).toMatchObject({
        ok: true,
        state: "SETTLED",
      });
      expect(await f.ledger.releaseHold(requestId)).toBe(true);
    } else {
      expect(await f.ledger.switchSupplierAttempt(fallback)).toMatchObject({
        ok: true,
        held_atoms: "15",
        ...(rebind ? { next_cell: cell } : {}),
      });
      expect(await f.ledger.releaseHold(requestId)).toBe(true);
    }
    expect(await f.ledger.getSupplierBalance(account, "USD")).toMatchObject({
      reserved_atoms: "80",
      spent_atoms: action === "settle" || action === "reconcile" ? "5" : "0",
    });
    expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
  }),
);

test("symptom: marking an attempt unknown moves a shared-cell shortage into a direct claim", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      kind: "CASH",
      external_ref: "unknown-shared-cell",
      amount_atoms: "200",
    });
    const expires = new Date(Date.now() + 60_000).toISOString();
    const { res, requestId } = await acquireChatHold(f.ledger, f, f.billingAccount.id, expires, {
      customer_atoms: "15",
      supplier_atoms: "37",
    });
    if (!res.ok) throw new Error(`Expected a funded hold: ${res.code}`);
    const account = f.accountA.id;
    const cell = res.supplier_cell;
    const attached = crypto.randomUUID();
    const neighbor = crypto.randomUUID();
    await db.begin(async (tx) => {
      await tx`INSERT INTO public.supplier_leases (id, node_id, account_id, currency, cell, remaining_atoms, expires_at)
        VALUES (${attached}::uuid, 'unknown-fixture', ${account}::uuid, 'USD', ${cell}, 37, ${expires}),
          (${neighbor}::uuid, 'neighbor-fixture', ${account}::uuid, 'USD', ${cell}, 80, ${expires})`;
      await tx`UPDATE public.billing_holds SET supplier_lease_id = ${attached}::uuid WHERE request_id = ${requestId}::uuid`;
      await tx`UPDATE public.supplier_cells SET reserved_atoms = 116
        WHERE account_id = ${account}::uuid AND currency = 'USD' AND cell = ${cell}`;
    });
    await expect(f.ledger.markUnknown(requestId)).rejects.toThrow("has no funded cell");
    const [held] = await db`SELECT h.state, h.supplier_lease_id, sl.remaining_atoms::text
      FROM public.billing_holds h JOIN public.supplier_leases sl ON sl.id = ${attached}::uuid
      WHERE h.request_id = ${requestId}::uuid`;
    expect(held).toEqual({ state: "HELD", supplier_lease_id: attached, remaining_atoms: "37" });
    await db`UPDATE public.supplier_cells SET reserved_atoms = 117
      WHERE account_id = ${account}::uuid AND currency = 'USD' AND cell = ${cell}`;
    expect(await f.ledger.markUnknown(requestId)).toBe(true);
    expect(await f.ledger.releaseHold(requestId)).toBe(true);
    expect(await f.ledger.getSupplierBalance(account, "USD")).toMatchObject({
      reserved_atoms: "80",
    });
    expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
  }));

test.each(["currency", "cell", "state"] as const)(
  "symptom: direct settlement fails to reject a supplier claim with an array-valued %s",
  (field) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        kind: "CASH",
        external_ref: "direct-scope-shape",
        amount_atoms: "20",
      });
      const { res, requestId, attemptId } = await acquireChatHold(
        f.ledger,
        f,
        f.billingAccount.id,
        new Date(Date.now() + 60_000).toISOString(),
        { customer_atoms: "15", supplier_atoms: "37" },
      );
      expect(res).toMatchObject({ ok: true });
      if (field === "state") expect(await f.ledger.markUnknown(requestId)).toBe(true);
      const wallet = await f.ledger.getWallet(f.billingAccount.id, "PTS");
      const terminal = makeChatCommit(f, requestId, attemptId, f.billingAccount.id, "6", "4");
      await db`UPDATE public.billing_holds SET supplier_holds = jsonb_set(supplier_holds,
        ARRAY['0', ${field}]::text[], jsonb_build_array(supplier_holds->0->${field}::text))
        WHERE request_id = ${requestId}::uuid`;
      expect(await f.ledger.commitTerminal(terminal)).toMatchObject({
        ok: false,
        code: "invalid_state",
      });
      expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toEqual(wallet);
      expect(await f.ledger.getSupplierBalance(f.accountA.id, "USD")).toMatchObject({
        reserved_atoms: "37",
        spent_atoms: "0",
      });
      await db`UPDATE public.billing_holds SET supplier_holds = jsonb_set(supplier_holds,
        ARRAY['0', ${field}]::text[], supplier_holds->0->${field}::text->0)
        WHERE request_id = ${requestId}::uuid`;
      expect(await f.ledger.commitTerminal(terminal)).toMatchObject({
        ok: true,
        supplier_cost_atoms: "5",
      });
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
    }),
);

test.each([
  "release",
  "settle",
  "reconcile",
  "rebind",
  "confirmed switch",
  "ambiguous switch",
  "mark unknown",
  "customer release",
] as const)("symptom: supplier %s rounds a persisted fractional cell to an integer", (action) =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const accountId = f.accountA.id;
    const billingAccountId = f.billingAccount.id;
    await f.ledger.creditWallet({
      billing_account_id: billingAccountId,
      currency: "PTS",
      kind: "CASH",
      external_ref: "fractional-cell-precision",
      amount_atoms: "100",
    });
    const { res, requestId, attemptId } = await acquireChatHold(
      f.ledger,
      f,
      billingAccountId,
      new Date(Date.now() + 60_000).toISOString(),
      { customer_atoms: "15", supplier_atoms: "37" },
    );
    if (!res.ok) throw new Error(`Expected a funded hold: ${res.code}`);
    if (action === "reconcile") expect(await f.ledger.markUnknown(requestId)).toBe(true);
    const fractionalCell = `${res.supplier_cell}.${"0".repeat(325)}1`;
    const writeCell = (value: string) => db`UPDATE public.billing_holds
        SET supplier_holds = jsonb_set(supplier_holds, '{0,cell}', ${value}::text::jsonb)
        WHERE request_id = ${requestId}::uuid`;
    const heldState = () => db`SELECT state, supplier_holds->0->>'cell' AS cell,
        jsonb_typeof(supplier_holds->0->'cell') AS cell_type
        FROM public.billing_holds WHERE request_id = ${requestId}::uuid`;
    await writeCell(fractionalCell);
    const original = await heldState();
    expect(original).toEqual([
      {
        state: action === "reconcile" ? "UNKNOWN" : "HELD",
        cell: fractionalCell,
        cell_type: "number",
      },
    ]);
    expect(await f.ledger.auditConservation()).toMatchObject({ ok: false });
    const wallet = await f.ledger.getWallet(billingAccountId, "PTS");
    const terminal = makeChatCommit(f, requestId, attemptId, billingAccountId, "6", "4");
    const reconcile = {
      request_id: requestId,
      attempt_id: attemptId,
      action: "SETTLE" as const,
      supplier_cost_atoms: "5",
      evidence_ref: "cell-precision-fixture",
      reason: "Final supplier amount",
      actor: "fixture",
    };
    const switchAttempt = {
      request_id: requestId,
      failed_attempt_id: attemptId,
      failed_outcome: action === "ambiguous switch" ? ("UNKNOWN" as const) : ("FAILED" as const),
      next_attempt_id: crypto.randomUUID(),
      next_account_id: action === "rebind" ? accountId : f.accountB.id,
      next_channel_id: action === "rebind" ? f.channelA.id : f.channelB.id,
      next_currency: "USD",
      next_supplier_atoms: "37",
    };
    if (action === "mark unknown" || action === "customer release") {
      const updated =
        action === "mark unknown"
          ? await f.ledger.markUnknown(requestId)
          : await f.ledger.releaseHold(requestId, "CUSTOMER");
      expect(updated).toBe(true);
      expect(await heldState()).toEqual([
        {
          state: action === "mark unknown" ? "UNKNOWN" : "RELEASED",
          cell: fractionalCell,
          cell_type: "number",
        },
      ]);
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: false });
    } else {
      if (action === "release") {
        await expect(f.ledger.releaseHold(requestId)).rejects.toThrow("Supplier funding");
      } else if (action === "settle") {
        expect(await f.ledger.commitTerminal(terminal)).toMatchObject({
          ok: false,
          code: "invalid_state",
        });
      } else if (action === "reconcile") {
        expect(await f.ledger.resolveSupplierAttempt(reconcile)).toMatchObject({
          ok: false,
          code: "supplier_attempt_conflict",
        });
      } else {
        expect(await f.ledger.switchSupplierAttempt(switchAttempt)).toMatchObject({
          ok: false,
          code: "hold_not_active",
        });
        expect(await f.ledger.getSupplierBalance(f.accountB.id, "USD")).toMatchObject({
          reserved_atoms: "0",
        });
      }
      expect(await heldState()).toEqual(original);
      expect(await f.ledger.getWallet(billingAccountId, "PTS")).toEqual(wallet);
    }
    expect(await f.ledger.getSupplierBalance(accountId, "USD")).toMatchObject({
      reserved_atoms: "37",
      spent_atoms: "0",
    });

    await writeCell(`${res.supplier_cell}.0`);
    if (action === "release") {
      expect(await f.ledger.releaseHold(requestId)).toBe(true);
    } else if (action === "settle") {
      expect(await f.ledger.commitTerminal(terminal)).toMatchObject({
        ok: true,
        supplier_cost_atoms: "5",
      });
    } else if (action === "reconcile") {
      expect(await f.ledger.resolveSupplierAttempt(reconcile)).toMatchObject({
        ok: true,
        state: "SETTLED",
      });
    } else if (
      action === "rebind" ||
      action === "confirmed switch" ||
      action === "ambiguous switch"
    ) {
      expect(await f.ledger.switchSupplierAttempt(switchAttempt)).toMatchObject({ ok: true });
    }
    expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
  }),
);

test.each(["canonical string", "integer decimal", "fractional number", "missing"] as const)(
  "symptom: hold replay returns an invalid supplier cell for a persisted %s",
  (representation) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const billingAccountId = f.billingAccount.id;
      await f.ledger.creditWallet({
        billing_account_id: billingAccountId,
        currency: "PTS",
        kind: "CASH",
        external_ref: "replay-supplier-cell",
        amount_atoms: "100",
      });
      const expires = new Date(Date.now() + 60_000).toISOString();
      const acquire = (fingerprint = "supplier-cell-replay") =>
        acquireChatHold(f.ledger, f, billingAccountId, expires, {
          idempotency_key: "supplier-cell-replay",
          fingerprint,
          customer_atoms: "15",
          supplier_atoms: "37",
        });
      const opened = await acquire();
      if (!opened.res.ok || opened.res.replayed) throw new Error("Expected a newly funded hold");
      const cell = opened.res.supplier_cell;
      const raw = {
        "canonical string": JSON.stringify(String(cell)),
        "integer decimal": `${cell}.0`,
        "fractional number": `${cell}.${"0".repeat(325)}1`,
        missing: null,
      }[representation];
      await db`UPDATE public.billing_holds
        SET supplier_holds = CASE WHEN ${raw}::text IS NULL THEN supplier_holds #- '{0,cell}'
          ELSE jsonb_set(supplier_holds, '{0,cell}', ${raw}::text::jsonb) END
        WHERE request_id = ${opened.requestId}::uuid`;
      const storedHold = () => db`SELECT state, supplier_holds::text FROM public.billing_holds
        WHERE request_id = ${opened.requestId}::uuid`;
      const before = await storedHold();
      const wallet = await f.ledger.getWallet(billingAccountId, "PTS");
      const supplier = await f.ledger.getSupplierBalance(f.accountA.id, "USD");
      const replay = await acquire();
      expect(replay.res).toMatchObject({
        ok: true,
        replayed: true,
        request_id: opened.requestId,
        existing_state: "HELD",
        supplier_cell:
          representation === "fractional number" || representation === "missing" ? null : cell,
      });
      expect((await acquire("different-payload")).res).toMatchObject({
        ok: false,
        code: "idempotency_conflict",
      });
      expect(await f.ledger.getWallet(billingAccountId, "PTS")).toEqual(wallet);
      expect(await f.ledger.getSupplierBalance(f.accountA.id, "USD")).toEqual(supplier);
      expect(await storedHold()).toEqual(before);
    }),
);

test("symptom: a malformed supplier attempt stops expiry cleanup before the next healthy lease", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const { ledger, accountA: account, billingAccount } = f;
    await ledger.creditWallet({
      billing_account_id: billingAccount.id,
      currency: "PTS",
      kind: "CASH",
      external_ref: "malformed-supplier-sweep",
      amount_atoms: "100",
    });
    const { res, requestId } = await acquireChatHold(
      ledger,
      f,
      billingAccount.id,
      new Date(Date.now() + 60_000).toISOString(),
      { customer_atoms: "15", supplier_atoms: "19" },
    );
    if (!res.ok || res.replayed) throw new Error("Expected a fresh supplier hold");
    const cell = res.supplier_cell;
    const malformed = crypto.randomUUID();
    const healthy = crypto.randomUUID();
    await db.begin(async (tx) => {
      await tx`INSERT INTO public.supplier_leases (id, node_id, account_id, currency, cell, expires_at, remaining_atoms)
        VALUES (${malformed}::uuid, 'invalid-lease-fixture', ${account.id}::uuid, 'USD', ${cell}, now() - interval '2 minutes', 19),
          (${healthy}::uuid, 'healthy-lease-fixture', ${account.id}::uuid, 'USD', ${cell}, now() - interval '1 minute', 0)`;
      await tx`UPDATE public.billing_holds SET supplier_lease_id = ${malformed}::uuid,
        supplier_holds = '[null]'::jsonb || supplier_holds WHERE request_id = ${requestId}::uuid`;
    });
    expect(await ledger.auditConservation()).toMatchObject({
      ok: false,
      reservation_mismatches: 1,
    });
    expect(await ledger.sweepExpiredLeases()).toBe(1);
    const [retained] =
      await db`SELECT h.supplier_lease_id, h.supplier_holds->0 = 'null'::jsonb AS malformed,
      l.state, l.remaining_atoms::text FROM public.billing_holds h JOIN public.supplier_leases l ON l.id = h.supplier_lease_id
      WHERE h.request_id = ${requestId}::uuid`;
    expect(retained).toEqual({
      supplier_lease_id: malformed,
      malformed: true,
      state: "ACTIVE",
      remaining_atoms: "19",
    });
    const [closed] = await db`SELECT state FROM public.supplier_leases WHERE id = ${healthy}::uuid`;
    expect(closed).toEqual({ state: "CLOSED" });
    expect(await ledger.getSupplierBalance(account.id, "USD")).toMatchObject({
      reserved_atoms: "19",
    });
    await db`UPDATE public.billing_holds SET supplier_holds = supplier_holds - 0 WHERE request_id = ${requestId}::uuid`;
    expect(await ledger.sweepExpiredLeases()).toBe(1);
    expect(await ledger.auditConservation()).toMatchObject({ ok: true });
  }));

test("upgrading with open holds loses a peer claim or counts rolled back changes twice", () =>
  withLedgerDb(
    async (db) => {
      const f = await seedFixture(db);
      const account = f.billingAccount.id;
      await f.ledger.creditWallet({
        billing_account_id: account,
        currency: "PTS",
        kind: "CASH",
        external_ref: "existing",
        amount_atoms: "500",
      });
      const expires = new Date(Date.now() + 60000).toISOString();
      const [first, peer] = await Promise.all(
        ["37", "80"].map((supplier_atoms) =>
          acquireChatHold(f.ledger, f, account, expires, {
            supplier_atoms,
            idempotency_key: supplier_atoms,
          }),
        ),
      );
      if (!first?.res.ok || !peer?.res.ok) throw Error("Missing existing holds");
      const cell = first.res.supplier_cell;
      expect(peer.res.supplier_cell).toBe(cell);
      await db`UPDATE public.billing_holds SET supplier_holds = jsonb_build_array(
        (supplier_holds->0) || jsonb_build_object('state','UNKNOWN','held_atoms','31','cell',${String(cell)}::text,'attempt_id',${crypto.randomUUID()}::uuid),
        (supplier_holds->0) || jsonb_build_object('held_atoms','49'))
        WHERE request_id=${peer.requestId}`;
      await migrate(db);
      const totals =
        () => db`SELECT held_atoms::text, invalid_claims::int FROM public.direct_supplier_totals
        WHERE account_id=${f.accountA.id} AND currency='USD' AND cell=${cell}`;
      expect(await totals()).toEqual([{ held_atoms: "117", invalid_claims: 0 }]);
      const rollback = new Error("rollback");
      await expect(
        db.begin(async (tx) => {
          await tx`DELETE FROM public.billing_holds WHERE request_id=${peer.requestId}`;
          const [row] =
            await tx`SELECT held_atoms::text FROM public.direct_supplier_totals WHERE account_id=${f.accountA.id} AND currency='USD' AND cell=${cell}`;
          expect(row?.held_atoms).toBe("37");
          throw rollback;
        }),
      ).rejects.toThrow(rollback);
      const commit = makeChatCommit(f, first.requestId, first.attemptId, account, "6", "4");
      for (const invalid of [
        "null",
        "49",
        '"049"',
        '"-1"',
        '"100000000000000000000000000000000000000"',
      ]) {
        const [set] =
          await db`UPDATE public.billing_holds SET supplier_holds=jsonb_set(supplier_holds,'{1,held_atoms}',${invalid}::text::jsonb) WHERE request_id=${peer.requestId} RETURNING (supplier_holds#>'{1,held_atoms}')::text AS value`;
        expect(set?.value).toBe(invalid);
        expect(await totals()).toEqual([{ held_atoms: "68", invalid_claims: 1 }]);
        expect(await f.ledger.commitTerminal(commit)).toMatchObject({
          ok: false,
          code: "invalid_state",
        });
      }
      await db`UPDATE public.billing_holds SET supplier_holds=jsonb_set(supplier_holds,'{1,held_atoms}','"49"'::jsonb) WHERE request_id=${peer.requestId}`;
      expect(await totals()).toEqual([{ held_atoms: "117", invalid_claims: 0 }]);
      for (const replayed of [false, true]) {
        expect(await f.ledger.commitTerminal(commit)).toMatchObject({
          ok: true,
          replayed,
          customer_atoms: "10",
          supplier_cost_atoms: "5",
        });
        expect(await totals()).toEqual([{ held_atoms: "80", invalid_claims: 0 }]);
      }
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
    },
    (db) => migrate(db, 2026121302),
  ));

test("conservation accepts a missing, overstated or falsely invalid direct supplier reserve after recovery", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const account = f.billingAccount.id;
    await f.ledger.creditWallet({
      billing_account_id: account,
      currency: "PTS",
      kind: "CASH",
      amount_atoms: "400",
      external_ref: "recovery",
    });
    const hold = await acquireChatHold(
      f.ledger,
      f,
      account,
      new Date(Date.now() + 60000).toISOString(),
      { idempotency_key: "recovery" },
    );
    if (!hold.res.ok) throw Error(hold.res.code);
    expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
    for (const [atoms, invalid] of [
      [101, 0],
      [99, 0],
      [100, 1],
    ] as const) {
      await db`UPDATE public.direct_supplier_totals SET held_atoms=${atoms},invalid_claims=${invalid} WHERE account_id=${f.accountA.id}`;
      expect(await f.ledger.auditConservation()).toMatchObject({
        ok: false,
        reservation_mismatches: 1,
      });
    }
    await db`DELETE FROM public.direct_supplier_totals WHERE account_id=${f.accountA.id}`;
    expect(await f.ledger.auditConservation()).toMatchObject({
      ok: false,
      reservation_mismatches: 1,
    });
    await db`INSERT INTO public.direct_supplier_totals VALUES(${f.accountA.id},'USD',${hold.res.supplier_cell},100,0)`;
    expect(await f.ledger.releaseHold(hold.requestId)).toBe(true);
    expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
  }));
