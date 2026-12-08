import { expect, test } from "bun:test";
import { createLedgerEngine, type AcquireHoldInput } from "@gateway/ledger";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

type LeasedHold = {
  billing_account_id: string;
  wallet_id: string;
  wallet_lease_id: string;
  supplier_lease_id: string;
  supplier_holds: string;
  node_id: string;
};

test("symptom: a leased admission batch locks supplier leases while a later wallet lease is still blocked", () =>
  withLedgerDb(async (db) => {
    const fixture = await seedFixture(db);
    const owner = createLedgerEngine(db, { leaseIdleReleaseMs: 60_000, batchWindowMs: 2 });
    const second = await fixture.catalog.upsertBillingAccount({
      name: "another-funded-wallet",
      currency: "PTS",
      rpm: 1_000,
      tpm: 100_000,
      concurrency: 100,
    });
    const accounts = [fixture.billingAccount.id, second.id];
    const expires = new Date(Date.now() + 30_000).toISOString();
    const registered: string[] = [];
    const reserve = async (billing_account_id: string) => {
      const input: AcquireHoldInput = {
        request_id: crypto.randomUUID(),
        attempt_id: crypto.randomUUID(),
        billing_account_id,
        currency: "PTS",
        operation: "chat",
        model: "gpt-4o",
        idempotency_key: null,
        fingerprint: "",
        customer_atoms: "200",
        supplier_account_id: fixture.accountA.id,
        supplier_channel_id: fixture.channelA.id,
        supplier_currency: "USD",
        supplier_atoms: "100",
        expires_at: expires,
      };
      expect(await owner.acquireHold(input)).toMatchObject({ ok: true });
      registered.push(input.request_id);
      return input.request_id;
    };
    let pending: Promise<unknown> | undefined;
    try {
      for (const id of accounts)
        await owner.creditWallet({
          billing_account_id: id,
          currency: "PTS",
          kind: "CASH",
          external_ref: "lock-order-funding",
          amount_atoms: "10000000",
        });
      await Promise.all(accounts.flatMap((id) => Array.from({ length: 16 }, () => reserve(id))));
      const controls = await Promise.all(accounts.map(reserve));
      const holds = await db<LeasedHold[]>`
        SELECT h.billing_account_id, h.wallet_id, h.wallet_lease_id, h.supplier_lease_id,
               h.supplier_holds::text, wl.node_id
        FROM public.billing_holds h JOIN public.wallet_leases wl ON h.wallet_lease_id = wl.id
        WHERE h.request_id = ANY(${controls}::uuid[])
        ORDER BY h.wallet_lease_id
      `;
      expect(holds).toHaveLength(2);
      const first = holds[0]!;
      const blocked = holds[1]!;
      expect(first.wallet_lease_id).not.toBe(blocked.wallet_lease_id);
      expect(first.node_id).toBe(blocked.node_id);
      const rolledBack = new Error("test admission released");
      const requests = holds.map(() => crypto.randomUUID());
      await db.begin(async (detaching) => {
        const [lock] = await detaching<{ pid: number }[]>`
          SELECT pg_backend_pid() AS pid FROM public.wallet_leases
          WHERE id = ${blocked.wallet_lease_id} FOR UPDATE
        `;
        pending = db
          .begin(async (admission) => {
            const [result] = await admission<{ admitted: string[] }[]>`
            SELECT public.acquire_leased_holds(
              ${first.node_id}, ${holds.map((hold) => hold.wallet_lease_id)}::uuid[],
              ${[...new Set(holds.map((hold) => hold.supplier_lease_id))]}::uuid[],
              ${requests}::uuid[], ${holds.map((hold) => hold.billing_account_id)}::uuid[],
              ${holds.map((hold) => hold.wallet_id)}::uuid[], ARRAY[NULL,NULL]::uuid[],
              ARRAY[NULL,NULL]::uuid[], ARRAY[NULL,NULL]::numeric[], ARRAY[NULL,NULL]::numeric[],
              ARRAY['chat','chat'], ARRAY['gpt-4o','gpt-4o'], ARRAY['',''],
              ARRAY[200,200]::numeric[], ${holds.map((hold) => hold.supplier_holds)}::text[],
              ${holds.map((hold) => hold.wallet_lease_id)}::uuid[],
              ${holds.map((hold) => hold.supplier_lease_id)}::uuid[],
              ${[expires, expires]}::timestamptz[]
            ) AS admitted
          `;
            expect(result?.admitted?.toSorted()).toEqual(requests.toSorted());
            throw rolledBack;
          })
          .catch((error: unknown) => {
            if (error !== rolledBack) throw error;
          });
        void pending.catch(() => undefined);
        const deadline = performance.now() + 2_000;
        let waiting = false;
        while (!waiting && performance.now() < deadline) {
          const [activity] = await db<{ waiting: boolean }[]>`
            SELECT EXISTS (
              SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
              AND ${lock!.pid}::int = ANY(pg_blocking_pids(pid))
            ) AS waiting
          `;
          waiting = activity?.waiting === true;
          if (!waiting) await Bun.sleep(10);
        }
        expect(waiting).toBe(true);
        const supplier = await detaching`
          SELECT id FROM public.supplier_leases WHERE id = ${blocked.supplier_lease_id}
          FOR UPDATE NOWAIT
        `;
        expect(supplier).toEqual([{ id: blocked.supplier_lease_id }]);
      });
      await pending;
    } finally {
      await pending?.catch(() => undefined);
      await Promise.all(registered.map((id) => owner.releaseHold(id)));
      await owner.drain();
    }
  }));
