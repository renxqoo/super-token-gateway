import { test } from "bun:test";
import assert from "node:assert/strict";
import { SQL } from "bun";
import { withLedgerDb } from "./ledger-fixture.ts";
import { createLedgerEngine } from "@gateway/ledger";

test("partial Outbox acknowledgements survive lease expiry with any unrelated shard locked", () =>
  withLedgerDb(async (db, url) => {
    const io = new SQL(url, { max: 2, connection: { lock_timeout: 150 } });
    const ledger = createLedgerEngine(io, { enableLeases: false });
    try {
      const consumers = Array.from({ length: 16 }, (_, i) => "replay-at-shard-" + i);
      for (const consumer of consumers)
        assert.deepEqual((await ledger.claimOutboxEvents(consumer)).events, []);
      const account = "00000000-0000-4000-8000-000000000001";
      const ids = Array.from({ length: 4 }, () => crypto.randomUUID());
      let activeShard = -1,
        redelivered = 0,
        states = 0;
      for (const [i, id] of ids.entries()) {
        const [r] =
          await db`INSERT INTO public.outbox_events(event_id,kind,billing_account_id,payload) VALUES (${id},'billing.settled',${account},${{ slot: i, atoms: String(7 + i * 3) }}::jsonb) RETURNING shard`;
        activeShard = r.shard;
      }
      for (const [lockedShard, name] of consumers.entries()) {
        if (lockedShard === activeShard) continue;
        const ready = Promise.withResolvers<void>(),
          unlock = Promise.withResolvers<void>();
        const guard = db
          .begin(async (tx) => {
            const [row] =
              await tx`SELECT shard FROM public.outbox_consumer_shards WHERE name=${name} AND shard=${lockedShard} FOR UPDATE`;
            assert.equal(row.shard, lockedShard);
            ready.resolve();
            await unlock.promise;
          })
          .catch((e) => {
            ready.reject(e);
            throw e;
          });
        try {
          await ready.promise;
          const first = await ledger.claimOutboxEvents(name, 3);
          assert.deepEqual(
            first.events.map((e) => e.event_id),
            ids.slice(0, 3),
          );
          assert.equal(
            await ledger.ackOutboxEvents(name, first.lease_token, first.events[0]!.seq),
            true,
          );
          const partial = await ledger.claimOutboxEvents(name, 2);
          assert.deepEqual(
            partial.events.map((e) => e.event_id),
            ids.slice(1, 3),
          );
          await db`UPDATE public.outbox_consumer_shards SET leased_until=now()-interval '1 second' WHERE name=${name} AND lease_token=${partial.lease_token}`;
          const retry = await ledger.claimOutboxEvents(name, 2);
          assert.deepEqual(retry.events, partial.events);
          assert.equal(
            await ledger.ackOutboxEvents(name, partial.lease_token, partial.events[1]!.seq),
            false,
          );
          assert.equal(
            await ledger.ackOutboxEvents(name, retry.lease_token, retry.events[1]!.seq),
            true,
          );
          const last = await ledger.claimOutboxEvents(name, 4);
          assert.deepEqual(
            last.events.map((e) => e.event_id),
            ids.slice(3),
          );
          assert.equal(
            await ledger.ackOutboxEvents(name, last.lease_token, last.events[0]!.seq),
            true,
          );
          assert.deepEqual((await ledger.claimOutboxEvents(name)).events, []);
          redelivered += retry.events.length;
          states++;
        } finally {
          unlock.resolve();
          await guard;
        }
      }
      assert.equal(states, 15);
      assert.equal(redelivered, 30);
    } finally {
      await ledger.drain();
      await io.close();
    }
  }));
