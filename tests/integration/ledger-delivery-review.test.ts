import { expect, test } from "bun:test";
import { createLedgerEngine } from "@gateway/ledger";
import { acquireChatHold, makeChatCommit, seedFixture, withLedgerDb } from "./ledger-fixture.ts";

test("property: delivery recovery and customer decisions fail on separate Gateway, Worker and finance roles", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const account = f.billingAccount.id;
    await f.ledger.creditWallet({
      billing_account_id: account,
      currency: "PTS",
      kind: "CASH",
      external_ref: "credit",
      amount_atoms: "1000",
    });
    const roles = await Bun.file(new URL("../../infra/postgres/roles.sql", import.meta.url)).text();
    const connection = await db.reserve();
    const ledger = createLedgerEngine(connection, { enableLeases: false });
    try {
      await connection.unsafe(
        roles.replace(/^\\set .*$/gm, "").replace(/^SELECT format\(.*\\gexec$/gm, ""),
      );
      for (const action of ["RELEASE", "SETTLE", "CONFIRM_CHARGE", "REFUND_REMAINDER"] as const) {
        const hold = await acquireChatHold(
          f.ledger,
          f,
          account,
          new Date(Date.now() + 60000).toISOString(),
          {
            customer_price_version_id: f.flatBillingPrice.id,
            supplier_cost_version_id: f.costPrice.id,
          },
        );
        expect(hold.res.ok).toBe(true);
        const request_id = hold.requestId;
        const measured = makeChatCommit(f, request_id, hold.attemptId, account);
        await connection`SET ROLE stg_data`;
        if (action === "SETTLE" || action === "RELEASE") {
          expect(
            await ledger.markUnknown(request_id, undefined, undefined, undefined, undefined, {
              reason: "NO_OUTPUT",
              measured,
            }),
          ).toBe(true);
        } else {
          await connection`INSERT INTO public.inference_request_logs (request_id,started_at,duration_ms,operation,attempts) VALUES (${request_id},now()-interval '1 hour',0,'chat','[]')`;
          expect(await ledger.commitTerminal(measured)).toMatchObject({ ok: true });
          await db`UPDATE public.billing_holds SET closed_at=now()-interval '16 minutes' WHERE request_id=${request_id}`;
        }
        await connection`SET ROLE stg_worker`;
        await ledger.processReconciliation(8);
        await connection`SET ROLE stg_control`;
        const cases = async () =>
          (await ledger.queryReconciliationCases({ filter: "review", request_id })).data;
        expect(await cases()).toHaveLength(1);
        const decision = {
          request_id,
          actor: "finance",
          reason: "verified delivery evidence",
          action,
          ...(action === "SETTLE"
            ? {
                usage: measured.usage,
                billing_price_id: f.flatBillingPrice.id,
                supplier_cost_atoms: "50",
              }
            : {}),
        };
        if (action === "SETTLE")
          await expect(
            ledger.resolveRequest({
              ...decision,
              usage: { input_tokens: "59", output_tokens: "40" },
            }),
          ).rejects.toMatchObject({ code: "reconcile_required_conflict" });
        const result = await ledger.resolveRequest(decision);
        expect(result.replayed).toBe(false);
        expect(await ledger.resolveRequest(decision)).toEqual({ ...result, replayed: true });
        expect(await cases()).toHaveLength(0);
        await connection`RESET ROLE`;
      }
      const [amounts] =
        await db`SELECT count(*)::int AS n, sum(customer_atoms-refunded_atoms)::text AS net FROM public.billing_charges`;
      expect(amounts).toEqual({ n: 3, net: "200" });
      expect((await f.ledger.getSupplierBalance(f.accountA.id, "USD")).spent_atoms).toBe("200");
      expect(await f.ledger.auditConservation()).toMatchObject({
        ok: true,
        unknown_holds: 0,
        open_holds: 0,
      });
    } finally {
      await ledger.drain();
      await connection`RESET ROLE`;
      connection.release();
    }
  }));

test("property: cancellation while the wallet lane is blocked leaves no later reservation", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const account = f.billingAccount.id;
    await f.ledger.creditWallet({
      billing_account_id: account,
      currency: "PTS",
      kind: "CASH",
      external_ref: "credit",
      amount_atoms: "1000",
    });
    const expires = new Date(Date.now() + 60000).toISOString();
    let active: ReturnType<typeof acquireChatHold> | undefined;
    try {
      await db.begin(async (tx) => {
        const [row] =
          await tx`SELECT pg_backend_pid() AS pid FROM public.wallets WHERE billing_account_id=${account} FOR UPDATE`;
        const running = new AbortController();
        active = acquireChatHold(f.ledger, f, account, expires, {
          admission: { signal: running.signal },
        });
        void active.catch(() => undefined);
        const end = performance.now() + 2000;
        let waiting = false;
        while (!waiting && performance.now() < end) {
          const [observed] =
            await db`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND ${row!.pid}::int=ANY(pg_blocking_pids(pid))) AS blocked`;
          waiting = observed!.blocked;
          if (!waiting) await Bun.sleep(5);
        }
        expect(waiting).toBe(true);
        running.abort();
        const pending = new AbortController();
        const cancel = acquireChatHold(f.ledger, f, account, expires, {
          admission: { signal: pending.signal },
        });
        pending.abort();
        const expired = acquireChatHold(f.ledger, f, account, expires, {
          admission: { signal: new AbortController().signal, deadline: performance.now() - 1 },
        });
        for (const result of await Promise.all([cancel, expired]))
          expect(result.res).toMatchObject({ ok: false, code: "ledger_busy" });
      });
    } finally {
      await active;
    }
    const accepted = await active;
    expect(accepted?.res.ok).toBe(true);
    await f.ledger.releaseHold(accepted!.requestId);
    await f.ledger.drain();
    expect(await db`SELECT request_id,state FROM public.billing_holds`).toEqual([
      { request_id: accepted!.requestId, state: "RELEASED" },
    ]);
    expect(await f.ledger.auditConservation()).toMatchObject({
      ok: true,
      open_holds: 0,
      unknown_holds: 0,
    });
  }));

test.each([null, 499, 503])(
  "expired gateway holds with status %s let a late usage receipt charge the customer",
  (status) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const account = f.billingAccount.id;
      await f.ledger.creditWallet({
        billing_account_id: account,
        currency: "PTS",
        kind: "CASH",
        external_ref: "credit",
        amount_atoms: "1000",
      });
      const h = await acquireChatHold(
        f.ledger,
        f,
        account,
        new Date(Date.now() + 60000).toISOString(),
        {
          customer_price_version_id: f.flatBillingPrice.id,
          supplier_cost_version_id: f.costPrice.id,
        },
      );
      expect(h.res.ok).toBe(true);
      const request_id = h.requestId;
      await db`INSERT INTO public.inference_request_logs (request_id,started_at,duration_ms,operation,attempts,status) VALUES (${request_id},now()-interval '1 hour',0,'chat','[]',${status})`;
      await db`UPDATE public.billing_holds SET expires_at=now()-interval '1 second' WHERE request_id=${request_id}`;
      expect(await f.ledger.sweepTimedOutHolds()).toBe(1);
      const receipt = {
        request_id,
        attempt_id: h.attemptId,
        account_id: f.accountA.id,
        channel_id: f.channelA.id,
        currency: "USD",
        actor: "finance",
        match_reason: "verified identity",
        evidence_ref: "invoice",
        provider_request_id: "vendor",
        verdict: "FINAL" as const,
        supplier_cost_atoms: "50",
        customer_usage: { input_tokens: "60", output_tokens: "40" },
      };
      expect(await f.ledger.submitReconciliationReceipt(receipt)).toMatchObject({
        status: "accepted",
      });
      expect(await f.ledger.processReconciliation(1)).toEqual({ receipts: 1, waivers: 0 });
      expect(
        await db`SELECT request_id FROM public.billing_charges WHERE request_id=${request_id}`,
      ).toHaveLength(0);
      const cases = await f.ledger.queryReconciliationCases({ filter: "review", request_id });
      expect(cases.data[0]).toMatchObject({
        delivery_review: { reason: "UNCONFIRMED" },
        supplier_holds: [{ state: "SETTLED" }],
      });
      expect((await f.ledger.getSupplierBalance(f.accountA.id, "USD")).spent_atoms).toBe("50");
    }),
);

test.each(["ac4b77b2-55ca-4a24-823f-b1e826434642", "AC4B77B2-55CA-4A24-823F-B1E826434642"])(
  "an applied receipt disappears from customer review for stored attempt %s",
  (attempt_id) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const account = f.billingAccount.id;
      await f.ledger.creditWallet({
        billing_account_id: account,
        currency: "PTS",
        external_ref: "receipt",
        kind: "CASH",
        amount_atoms: "1000",
      });
      const held = await acquireChatHold(
        f.ledger,
        f,
        account,
        new Date(Date.now() + 60000).toISOString(),
        {
          attempt_id,
          customer_price_version_id: f.flatBillingPrice.id,
          supplier_cost_version_id: f.costPrice.id,
        },
      );
      expect(held.res.ok).toBe(true);
      const request_id = held.requestId;
      const provider_request_id = "receipt";
      expect(
        await f.ledger.markUnknown(
          request_id,
          new Map([[attempt_id, provider_request_id]]),
          undefined,
          undefined,
          undefined,
          { reason: "NO_OUTPUT" },
        ),
      ).toBe(true);
      const usage = { input_tokens: "30", output_tokens: "10" };
      expect(
        await f.ledger.submitReconciliationReceipt({
          request_id,
          attempt_id: attempt_id.toLowerCase(),
          account_id: f.accountA.id,
          channel_id: f.channelA.id,
          currency: "USD",
          provider_request_id,
          evidence_ref: "invoice",
          actor: "finance",
          verdict: "FINAL",
          supplier_cost_atoms: "20",
          customer_usage: usage,
        }),
      ).toMatchObject({ status: "accepted" });
      expect(await f.ledger.processReconciliation(1)).toEqual({ receipts: 1, waivers: 0 });
      const [review] = (await f.ledger.queryReconciliationCases({ request_id, filter: "review" }))
        .data;
      expect(review?.receipts).toMatchObject([{ state: "APPLIED", result: "supplier_settled" }]);
      expect(review?.delivery_review?.usage).toEqual(usage);
      expect(
        await f.ledger.resolveRequest({
          request_id,
          action: "SETTLE",
          usage,
          actor: "finance",
          reason: "verified output",
          billing_price_id: f.flatBillingPrice.id,
          supplier_cost_atoms: "20",
        }),
      ).toMatchObject({ state: "UNKNOWN_RESOLVED" });
      expect(await f.ledger.getWallet(account, "PTS")).toMatchObject({
        spent_atoms: "40",
        reserved_atoms: "0",
      });
      expect(await f.ledger.getSupplierBalance(f.accountA.id, "USD")).toMatchObject({
        spent_atoms: "20",
        reserved_atoms: "0",
      });
    }),
);

test.each([
  "exact",
  "missing",
  "uncertain",
  "sent",
  "different-attempt",
  "different-channel",
  "another-attempt",
  "provider-id",
  "upstream-status",
  "output",
  "receipt",
  "nonfinal",
])("property: early cancellation cleanup can release the wrong funds with evidence %s", (variant) =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const account = f.billingAccount.id;
    await f.ledger.creditWallet({
      billing_account_id: account,
      currency: "PTS",
      kind: "CASH",
      amount_atoms: "1000",
      external_ref: "credit",
    });
    const h = await acquireChatHold(
      f.ledger,
      f,
      account,
      new Date(Date.now() + 3600000).toISOString(),
    );
    expect(h.res.ok).toBe(true);
    const request_id = h.requestId;
    const diagnostics = {
      outcome: "cancelled",
      client_transport: "sse",
      client_http_status: 200,
      ...(variant === "output" ? { business_output: true } : {}),
    };
    await db`INSERT INTO public.inference_request_logs(request_id, started_at,duration_ms,operation,attempts,status,diagnostics)
       VALUES (${request_id},now(),1,'chat','[]',${variant === "nonfinal" ? null : 499},${diagnostics}::jsonb)`;
    const details = {
      order: 1,
      channel: "source-chat",
      channel_id: variant === "different-channel" ? crypto.randomUUID() : f.channelA.id,
      dispatch: variant === "uncertain" || variant === "sent" ? variant : "not_sent",
      gateway_error: { code: "client_aborted", stage: "request_prepare" },
      ...(variant === "upstream-status" ? { upstream_status: 200 } : {}),
    };
    if (variant !== "missing")
      await db`INSERT INTO public.inference_attempt_diagnostics(request_id,attempt_id,details,write_version)
      VALUES(${request_id},${variant === "different-attempt" ? crypto.randomUUID() : h.attemptId},${details}::jsonb,2)`;
    if (variant === "another-attempt")
      await db`INSERT INTO public.inference_attempt_diagnostics(request_id,attempt_id,details,write_version)
      VALUES(${request_id},${crypto.randomUUID()},'{"dispatch":"sent"}',1)`;
    if (variant === "provider-id")
      await f.ledger.rememberProviderRequestId(request_id, h.attemptId, "remote");
    if (variant === "receipt")
      expect(
        await f.ledger.submitReconciliationReceipt({
          request_id,
          attempt_id: h.attemptId,
          account_id: f.accountA.id,
          channel_id: f.channelA.id,
          currency: "USD",
          actor: "finance",
          match_reason: "manual link",
          evidence_ref: "invoice",
          provider_request_id: "remote",
          verdict: "FINAL",
          supplier_cost_atoms: "50",
        }),
      ).toMatchObject({ status: "accepted" });
    const roles = await Bun.file(new URL("../../infra/postgres/roles.sql", import.meta.url)).text();
    const connection = await db.reserve();
    const ledger = createLedgerEngine(connection, { enableLeases: false });
    try {
      await connection.unsafe(
        roles.replace(/^\\set .*$/gm, "").replace(/^SELECT format\(.*\\gexec$/gm, ""),
      );
      await connection`SET ROLE stg_worker`;
      for (let pass = 0; pass < 2; pass++) {
        await ledger.processReconciliation(1);
        const expected = variant === "exact" ? "RELEASED" : "HELD";
        expect(
          (
            await db`SELECT state,supplier_holds->0->>'state' AS supplier FROM public.billing_holds WHERE request_id=${request_id}`
          )[0],
        ).toEqual({ state: expected, supplier: expected });
        expect(await f.ledger.getWallet(account, "PTS")).toMatchObject({
          spent_atoms: "0",
          reserved_atoms: variant === "exact" ? "0" : "200",
        });
        expect(await f.ledger.getSupplierBalance(f.accountA.id, "USD")).toMatchObject({
          spent_atoms: "0",
          reserved_atoms: variant === "exact" ? "0" : "100",
        });
      }
      expect(await db`SELECT request_id FROM public.billing_charges`).toHaveLength(0);
      expect((await f.ledger.auditConservation()).ok).toBe(true);
    } finally {
      await ledger.drain();
      await connection`RESET ROLE`;
      connection.release();
    }
  }),
);

test.each(["hold", "supplier"])(
  "property: a locked %s starves unrelated cancellation recovery across worker ticks",
  (blocked) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const account = f.billingAccount.id;
      await f.ledger.creditWallet({
        billing_account_id: account,
        currency: "PTS",
        kind: "CASH",
        amount_atoms: "2000",
        external_ref: "credit",
      });
      const expires = Date.now() + 3600000;
      const cancel = async (which: "A" | "B", offset: number) => {
        const channel = which === "A" ? f.channelA : f.channelB;
        const upstream = which === "A" ? f.accountA : f.accountB;
        const h = await acquireChatHold(
          f.ledger,
          f,
          account,
          new Date(expires + offset).toISOString(),
          { supplier_account_id: upstream.id, supplier_channel_id: channel.id },
        );
        expect(h.res.ok).toBe(true);
        const details = {
          order: 1,
          channel: which,
          channel_id: channel.id,
          dispatch: "not_sent",
          gateway_error: { code: "client_aborted", stage: "request_prepare" },
        };
        await db`INSERT INTO public.inference_request_logs(request_id, started_at,duration_ms,operation,attempts,status,diagnostics)
        VALUES(${h.requestId},now(),1,'chat','[]',499,'{"outcome":"cancelled","client_transport":"http","client_http_status":null}')`;
        await db`INSERT INTO public.inference_attempt_diagnostics(request_id,attempt_id,details,write_version)
        VALUES(${h.requestId},${h.attemptId},${details}::jsonb,2)`;
        return h.requestId;
      };
      const hot = await Promise.all([cancel("A", 0), cancel("A", 0)]);
      const healthy = await cancel("B", 1000);
      await db.begin(async (tx) => {
        if (blocked === "hold") {
          expect(
            await tx`SELECT request_id FROM public.billing_holds WHERE request_id=ANY(${hot}::uuid[]) FOR NO KEY UPDATE`,
          ).toHaveLength(2);
        } else {
          expect(
            (
              await tx`SELECT cell FROM public.supplier_cells WHERE account_id=${f.accountA.id} FOR NO KEY UPDATE`
            ).length,
          ).toBeGreaterThan(0);
        }
        for (let pass = 0; pass < 3; pass++) await f.ledger.processReconciliation(1);
        expect(
          (await db`SELECT state FROM public.billing_holds WHERE request_id=${healthy}`)[0]?.state,
        ).toBe("RELEASED");
        expect(
          await db`SELECT request_id FROM public.billing_holds WHERE state='HELD'`,
        ).toHaveLength(2);
        expect(await f.ledger.getWallet(account, "PTS")).toMatchObject({
          reserved_atoms: "400",
          spent_atoms: "0",
        });
      });
      for (let pass = 0; pass < 2; pass++) await f.ledger.processReconciliation(1);
      expect(await f.ledger.auditConservation()).toMatchObject({
        ok: true,
        open_holds: 0,
        unknown_holds: 0,
      });
      expect(await f.ledger.getWallet(account, "PTS")).toMatchObject({
        reserved_atoms: "0",
        spent_atoms: "0",
      });
    }),
);

async function prepareReview(
  db: Parameters<typeof seedFixture>[0],
  kind: "catalog" | "uppercase" | "receipt" = "catalog",
) {
  const upperStored = kind !== "catalog";
  const f = await seedFixture(db);
  const account = f.billingAccount.id;
  await f.ledger.creditWallet({
    billing_account_id: account,
    currency: "PTS",
    kind: "CASH",
    amount_atoms: "1000",
    external_ref: "review-price",
  });
  const held = await acquireChatHold(
    f.ledger,
    f,
    account,
    new Date(Date.now() + 60000).toISOString(),
    {
      customer_price_version_id: upperStored
        ? f.flatBillingPrice.id.toUpperCase()
        : f.flatBillingPrice.id,
      supplier_cost_version_id: upperStored ? f.costPrice.id.toUpperCase() : f.costPrice.id,
    },
  );
  expect(held.res.ok).toBe(true);
  const measured = makeChatCommit(f, held.requestId, held.attemptId, account);
  expect(
    await f.ledger.markUnknown(
      held.requestId,
      new Map([[held.attemptId, "price-receipt"]]),
      undefined,
      undefined,
      undefined,
      kind === "receipt"
        ? undefined
        : {
            reason: "NO_OUTPUT",
            measured,
          },
    ),
  ).toBe(true);
  const decision = {
    request_id: held.requestId,
    action: "SETTLE" as const,
    usage: measured.usage,
    billing_price_id: f.flatBillingPrice.id,
    supplier_cost_atoms: "50",
    actor: "finance",
    reason: "Verified delivery",
  };
  async function checkBalances() {
    expect(await f.ledger.getWallet(account, "PTS")).toMatchObject({
      spent_atoms: "100",
      reserved_atoms: "0",
    });
    expect(await f.ledger.getSupplierBalance(f.accountA.id, "USD")).toMatchObject({
      spent_atoms: "50",
      reserved_atoms: "0",
    });
    expect(
      await db`SELECT cost_version_id,billing_price_id FROM public.billing_charges WHERE request_id=${held.requestId}::uuid`,
    ).toEqual([{ cost_version_id: f.costPrice.id, billing_price_id: f.flatBillingPrice.id }]);
  }
  return { f, decision, checkBalances, attemptId: held.attemptId };
}

for (const field of ["billing_price_id", "supplier_cost_version_id"] as const) {
  test(`property: delivery SETTLE accepts a valid uppercase ${field} on first approval and replay`, () =>
    withLedgerDb(async (db) => {
      const { f, decision, checkBalances } = await prepareReview(db);
      const ids = {
        billing_price_id: decision.billing_price_id,
        supplier_cost_version_id: f.costPrice.id,
      };
      const upper = { ...decision, ...ids, [field]: ids[field].toUpperCase() };
      expect(await f.ledger.resolveRequest(upper)).toEqual({
        replayed: false,
        state: "UNKNOWN_RESOLVED",
      });
      for (const input of [upper, { ...decision, ...ids }, decision]) {
        expect(await f.ledger.resolveRequest(input)).toEqual({
          replayed: true,
          state: "UNKNOWN_RESOLVED",
        });
      }
      await checkBalances();
    }));
}

for (const when of ["before approval", "after approval"] as const) {
  test(`property: delivery SETTLE must reject a different supplier version with identical rates ${when}`, () =>
    withLedgerDb(async (db) => {
      const { f, decision, checkBalances } = await prepareReview(db);
      const other = await f.catalog.createPriceVersion({
        side: "SUPPLIER",
        currency: "USD",
        basis: "PROVIDER_USAGE",
        rates: f.costPrice.rates,
      });
      expect(other.id).not.toBe(f.costPrice.id);
      const original = { ...decision, supplier_cost_version_id: f.costPrice.id };
      if (when === "after approval") {
        expect(await f.ledger.resolveRequest(decision)).toMatchObject({ replayed: false });
        expect(await f.ledger.resolveRequest(original)).toMatchObject({ replayed: true });
      }
      await expect(
        f.ledger.resolveRequest({ ...decision, supplier_cost_version_id: other.id }),
      ).rejects.toMatchObject({ code: "reconcile_required_conflict" });
      expect(await f.ledger.resolveRequest(original)).toMatchObject({
        replayed: when === "after approval",
      });
      await checkBalances();
    }));
}

test("symptom: the same UUID in an uppercase reservation prevents delivery approval using the catalog price", () =>
  withLedgerDb(async (db) => {
    const { f, decision, checkBalances } = await prepareReview(db, "uppercase");
    expect(
      await f.ledger.resolveRequest({ ...decision, supplier_cost_version_id: f.costPrice.id }),
    ).toMatchObject({ replayed: false });
    expect(await f.ledger.resolveRequest(decision)).toMatchObject({ replayed: true });
    await checkBalances();
  }));

test("symptom: a final receipt cannot find the original price when the frozen UUID is uppercase", () =>
  withLedgerDb(async (db) => {
    const { f, decision, attemptId, checkBalances } = await prepareReview(db, "receipt");
    expect(
      await f.ledger.submitReconciliationReceipt({
        request_id: decision.request_id,
        attempt_id: attemptId,
        account_id: f.accountA.id,
        channel_id: f.channelA.id,
        currency: "USD",
        provider_request_id: "price-receipt",
        evidence_ref: "supplier-invoice",
        actor: "finance",
        verdict: "FINAL",
        supplier_cost_atoms: "50",
        customer_usage: decision.usage,
      }),
    ).toMatchObject({ status: "accepted" });
    expect(await f.ledger.processReconciliation(1)).toMatchObject({ receipts: 1 });
    expect(
      await db`SELECT state,result FROM public.billing_reconciliation_receipts WHERE attempt_id=${attemptId}::uuid`,
    ).toEqual([{ state: "APPLIED", result: "settled" }]);
    await checkBalances();
  }));
