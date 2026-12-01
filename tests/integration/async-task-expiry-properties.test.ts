import { test } from "bun:test";
import assert from "node:assert/strict";
import {
  seedFixture,
  withLedgerDb,
  insertAsyncTaskFixture,
  getAsyncTaskFixture,
} from "./ledger-fixture.ts";
import { createAsyncTasksRepository } from "@gateway/ledger";

test("stale task expiry only wins when no newer poll commits first", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db),
      repo = createAsyncTasksRepository(db);
    const key = await f.catalog.upsertApiKey({
      name: "expiry fixtures",
      billing_account_id: f.billingAccount.id,
      verifier: "expiry-example",
      prefix: "expiry",
    });
    const maxAge = 2 * 3_600_000;
    const makeTask = (status: "PROCESSING" | "QUEUED") =>
      insertAsyncTaskFixture(db, {
        id: "vid_" + crypto.randomUUID(),
        request_id: crypto.randomUUID(),
        charge_id: null,
        billing_account_id: f.billingAccount.id,
        api_key_id: key.id,
        channel_id: f.channelA.id,
        model: "video",
        operation: "videos",
        upstream_task_id: crypto.randomUUID(),
        status,
      });

    for (const initial of ["QUEUED", "PROCESSING"] as const) {
      for (const polled of ["PROCESSING", "SUCCEEDED"] as const) {
        for (const ordering of ["poll commits", "poll rolls back", "sweep first"] as const) {
          const task = await makeTask(initial),
            fresh = await makeTask(initial);
          await db`UPDATE public.async_tasks SET updated_at=now()-interval '3 hours' WHERE id=${task.id}`;
          const payload = { id: task.id, status: polled, result_json: { progress: 17 } };
          let transitions;
          if (ordering === "sweep first") {
            transitions = await repo.expireStaleTasks(maxAge, 1);
            const late = await repo.updateFromPoll(payload);
            assert.equal(late?.status, "FAILED");
          } else {
            const locked = Promise.withResolvers<number>(),
              release = Promise.withResolvers<void>();
            const rollback = new Error("expected");
            const writing = db
              .begin(async (tx) => {
                const updated = await createAsyncTasksRepository(tx).updateFromPoll(payload);
                assert.equal(updated?.status, polled);
                const [pid] = await tx`SELECT pg_backend_pid() AS pid`;
                locked.resolve(pid.pid);
                await release.promise;
                if (ordering === "poll rolls back") throw rollback;
              })
              .catch((e) => {
                if (e !== rollback) {
                  locked.reject(e);
                  throw e;
                }
              });
            const pid = await locked.promise;
            const sweep = repo.expireStaleTasks(maxAge, 1);
            try {
              let blocked = false;
              const deadline = performance.now() + 5000;
              while (!blocked && performance.now() < deadline) {
                const [x] =
                  await db`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND ${pid}=ANY(pg_blocking_pids(pid))) AS waited`;
                blocked = x.waited;
                if (!blocked) await Bun.sleep(1);
              }
              assert.equal(blocked, true);
            } finally {
              release.resolve();
              await Promise.all([writing, sweep]);
            }
            transitions = await sweep;
          }
          const expired = ordering !== "poll commits";
          const result = await getAsyncTaskFixture(db, task.id);
          assert.equal(transitions, expired ? 1 : 0);
          assert.equal(result?.status, expired ? "FAILED" : polled);
          assert.equal(result?.failure_category, expired ? "TIMEOUT" : null);
          assert.equal((await getAsyncTaskFixture(db, fresh.id))?.status, initial);
          assert.equal(await repo.expireStaleTasks(maxAge, 1), 0);
        }
      }
    }
  }));
