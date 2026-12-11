import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { test } from "bun:test";
import assert from "node:assert/strict";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";
const permutations = [
  [2, 5, 9],
  [2, 9, 5],
  [5, 2, 9],
  [5, 9, 2],
  [9, 2, 5],
  [9, 5, 2],
];
test("source revisions retain the maximum revision and its payload under every order and reverse replay", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);

    for (const kind of ["billing", "channel"] as const) {
      for (const [index, order] of permutations.entries()) {
        const id = crypto.randomUUID();
        const write = (revision: number) => {
          const name = `audit-${kind}-${index}-${revision}`;
          const common = {
            id,
            name,
            rpm: 101 + revision,
            concurrency: 4,
            source_revision: revision,
          };
          return kind === "billing"
            ? f.catalog.upsertBillingAccount({ ...common, currency: "PTS", tpm: 1000 })
            : f.catalog.upsertChannel({
                ...common,
                account_id: f.accountA.id,
                adapter_version_id: builtinAdapterVersionId("openai"),
                base_url: "https://unit.invalid",
                secret_ciphertext: "fixture",
              });
        };
        let max: number | undefined;
        for (const revision of [...order, ...order.toReversed()]) {
          if (max !== undefined && revision < max)
            await assert.rejects(
              write(revision),
              (error: unknown) =>
                error instanceof Error && "code" in error && error.code === "stale_revision",
            );
          else assert.equal((await write(revision)).source_revision, revision);
          max = Math.max(revision, max ?? revision);
          const [stored] =
            kind === "billing"
              ? await db`SELECT name,rpm,source_revision FROM public.billing_accounts WHERE id=${id}`
              : await db`SELECT name,rpm,source_revision FROM public.channels WHERE id=${id}`;
          assert.deepEqual(
            { ...stored },
            { name: `audit-${kind}-${index}-${max}`, rpm: 101 + max, source_revision: max },
          );
        }
      }
    }
  }));
test("snapshot fields and epoch share one committed image through blocked reads, commits and rollbacks", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const id = f.billingAccount.id;
    const observe = async () => {
      const s = await f.catalog.loadSnapshot();
      const account = s.billingAccounts.get(id)!;
      return { epoch: s.epoch, name: account.name, rpm: account.rpm };
    };
    let n = 0;
    for (const gate of ["config_epoch", "billing_accounts"] as const) {
      for (const epochFirst of [false, true]) {
        for (const persists of [false, true]) {
          const prior = await observe();
          const next = { name: `unique ${n}`, rpm: 3 + n * 2, epoch: prior.epoch + 1 };
          const locked = Promise.withResolvers<number>(),
            release = Promise.withResolvers<void>();
          const rollback = new Error("expected rollback");
          const tx = db
            .begin(async (t) => {
              if (gate === "billing_accounts")
                await t`LOCK TABLE public.billing_accounts IN ACCESS EXCLUSIVE MODE`;
              else await t`LOCK TABLE public.config_epoch IN ACCESS EXCLUSIVE MODE`;
              const [row] = await t`SELECT pg_backend_pid() AS pid`;
              locked.resolve(row.pid);
              await release.promise;
              const writePayload = () =>
                t`UPDATE public.billing_accounts SET name=${next.name},rpm=${next.rpm} WHERE id=${id}`;
              const writeEpoch = () =>
                t`UPDATE public.config_epoch SET version=version+1 WHERE id=1`;
              if (epochFirst) {
                await writeEpoch();
                await writePayload();
              } else {
                await writePayload();
                await writeEpoch();
              }
              if (!persists) throw rollback;
            })
            .catch((e) => {
              if (e !== rollback) throw e;
            });
          const blockingPid = await Promise.race([
            locked.promise,
            tx.then(() => {
              throw new Error("Writer ended before acquiring its lock");
            }),
          ]);
          const pending = observe();
          try {
            const deadline = performance.now() + 5000;
            let blocked = false;
            while (!blocked && performance.now() < deadline) {
              const [row] =
                await db`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND ${blockingPid}=ANY(pg_blocking_pids(pid))) AS waiting`;
              blocked = row.waiting;
              if (!blocked) await Bun.sleep(1);
            }
            assert.equal(blocked, true);
          } finally {
            release.resolve();
            await Promise.all([tx, pending]);
          }
          const first = await pending,
            second = await observe();
          assert.deepEqual(second, persists ? next : prior);
          assert.deepEqual(first, first.epoch === prior.epoch ? prior : next);
          if (!persists) assert.deepEqual(first, prior);
          n++;
        }
      }
    }
  }));
