import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { test } from "bun:test";
import assert from "node:assert/strict";
import { createCatalogRepository } from "@gateway/ledger";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";
const permutations = [
  [2, 5, 9],
  [2, 9, 5],
  [5, 2, 9],
  [5, 9, 2],
  [9, 2, 5],
  [9, 5, 2],
];

test("property: a large catalog refresh preserves every account binding and drops rotated or removed keys", () =>
  withLedgerDb(async (db) => {
    const catalog = createCatalogRepository(db);
    const count = 4097;
    await db`
      INSERT INTO public.billing_accounts (id, name, currency, rpm, tpm, concurrency)
      SELECT gen_random_uuid(), 'tenant-' || n, 'USD', n, 50000, 8
      FROM generate_series(1, ${count}::int) n
    `;
    await db`
      INSERT INTO public.api_keys (id, billing_account_id, name, verifier, prefix)
      SELECT gen_random_uuid(), id, name, 'key-' || rpm, 'fixture' FROM public.billing_accounts
    `;
    const before = await catalog.loadSnapshot();
    assert.equal(before.billingAccounts.size, count);
    assert.equal(before.keysByVerifier.size, count);
    await db.begin(async (tx) => {
      await tx`DELETE FROM public.api_keys WHERE verifier = 'key-1'`;
      await tx`UPDATE public.api_keys SET verifier = 'rotated' WHERE verifier = 'key-2048'`;
      await tx`UPDATE public.api_keys SET enabled = false WHERE verifier = 'key-4097'`;
      await tx`UPDATE public.billing_accounts SET concurrency = 3 WHERE rpm % 2 = 0`;
      await tx`UPDATE public.config_epoch SET version = version + 1 WHERE id = 1`;
    });
    const current = await catalog.loadSnapshot(before);
    assert.equal(current.epoch, before.epoch + 1);
    assert.equal(current.billingAccounts.size, count);
    assert.equal(current.keysByVerifier.size, count - 1);
    assert.equal(current.keysByVerifier.has("key-1"), false);
    assert.equal(current.keysByVerifier.has("key-2048"), false);
    for (let n = 1; n <= count; n++) {
      const prior = before.keysByVerifier.get(`key-${n}`)!;
      assert.equal(prior.enabled, true);
      assert.equal(before.billingAccounts.get(prior.billing_account_id)?.concurrency, 8);
      const account = current.billingAccounts.get(prior.billing_account_id)!;
      assert.equal(account.name, `tenant-${n}`);
      assert.equal(account.concurrency, n % 2 === 0 ? 3 : 8);
      if (n === 1) continue;
      const key = current.keysByVerifier.get(n === 2048 ? "rotated" : `key-${n}`)!;
      assert.equal(key.billing_account_id, account.id);
      assert.equal(key.enabled, n !== count);
    }
  }));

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
