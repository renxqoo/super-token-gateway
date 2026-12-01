import { expect, test } from "bun:test";
import type { SQL } from "bun";
import {
  createCatalogRepository,
  createDatabase,
  createPluginReleaseRepository,
  type PluginReleaseChange,
} from "@gateway/ledger";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

async function backendId(db: SQL): Promise<number> {
  const [row] = await db<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
  return row!.pid;
}

async function waitForBlock(db: SQL, waiter: number, blocker: number): Promise<void> {
  const deadline = performance.now() + 3_000;
  do {
    const [row] = await db<{ blocked: boolean }[]>`
      SELECT ${blocker}::int = ANY(pg_blocking_pids(${waiter}::int)) AS blocked
    `;
    if (row?.blocked) return;
    await Bun.sleep(10);
  } while (performance.now() < deadline);
  throw new Error(`Expected backend ${waiter} to wait on ${blocker}`);
}

function releaseAt(expectedEpoch: number, changes: PluginReleaseChange[]) {
  return {
    id: crypto.randomUUID(),
    actor: "publication-race",
    request_digest: "1".repeat(64),
    expected_epoch: expectedEpoch,
    rollback_of: null,
    changes,
  };
}

test("symptom: concurrent channel edit and provider publication deadlock over the same binding", () =>
  withLedgerDb(async (db, url) => {
    const { catalog, accountA, channelA } = await seedFixture(db);
    const publishDb = createDatabase(url, 1);
    const editDb = createDatabase(url, 1);
    const gateDb = createDatabase(url, 1);
    const input = {
      id: channelA.id,
      account_id: accountA.id,
      name: channelA.name,
      kind: channelA.kind,
      base_url: channelA.base_url,
      rpm: 27,
      concurrency: channelA.concurrency,
    };
    const target = { channel_id: channelA.id, provider_plugin_id: channelA.provider_plugin_id! };
    const command = releaseAt(await catalog.getEpoch(), [{ before: target, after: target }]);
    try {
      await db`
        CREATE FUNCTION public.test_publication_gate() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF current_setting('application_name') = 'test_provider_publication' THEN
            PERFORM pg_advisory_xact_lock(668812, 19211);
          END IF;
          RETURN NULL;
        END;
        $$
      `;
      await db`
        CREATE TRIGGER test_publication_gate BEFORE UPDATE ON public.channels
        FOR EACH STATEMENT EXECUTE FUNCTION public.test_publication_gate()
      `;
      await publishDb`SET application_name = 'test_provider_publication'`;
      const [publisher, editor, gate] = await Promise.all([
        backendId(publishDb),
        backendId(editDb),
        backendId(gateDb),
      ]);
      let done: Promise<PromiseSettledResult<unknown>[]> | undefined;
      await gateDb.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(668812, 19211)`;
        const publish = createPluginReleaseRepository(publishDb).publish(command);
        void publish.catch(() => undefined);
        await waitForBlock(db, publisher, gate);
        const edit = createCatalogRepository(editDb).upsertChannel(input);
        done = Promise.allSettled([publish, edit]);
        await waitForBlock(db, editor, publisher);
      });
      const outcomes = await done!;
      for (const outcome of outcomes) if (outcome.status === "rejected") throw outcome.reason;
      const [channel] = await db`
        SELECT rpm, provider_plugin_id FROM public.channels WHERE id = ${input.id}
      `;
      expect(channel).toEqual({ rpm: 27, provider_plugin_id: target.provider_plugin_id });
      const events = await db`
        SELECT event_id FROM public.outbox_events WHERE kind = 'catalog.channel_bindings_changed'
      `;
      expect(events).toHaveLength(1);

      const originalProvider = await catalog.getPlugin(target.provider_plugin_id);
      const replacement = await catalog.upsertPlugin({
        name: "fixture-provider-replacement",
        version: "1",
        capability: "PROVIDER",
        kind: "DECLARATIVE",
        provider_config: originalProvider!.provider_config,
      });
      const [prior] =
        await db`SELECT config_revision::int AS revision FROM public.channels WHERE id = ${input.id}`;
      await verifyEditBeforeRelease(
        db,
        url,
        "public.channels",
        [
          {
            before: target,
            after: { ...target, provider_plugin_id: replacement.id },
          },
        ],
        (writer) => createCatalogRepository(writer).upsertChannel({ ...input, rpm: 53 }),
        async (published) => {
          const revision = Number(prior!.revision) + (published ? 2 : 1);
          const [binding] =
            await db`SELECT rpm, provider_plugin_id, config_revision::int AS revision
          FROM public.channels WHERE id = ${input.id}`;
          expect(binding).toEqual({
            rpm: 53,
            provider_plugin_id: published ? replacement.id : target.provider_plugin_id,
            revision,
          });
          expect((await catalog.getPlugin(replacement.id))?.enabled).toBe(published);
          const updates = await db`SELECT payload FROM public.outbox_events
          WHERE kind = 'catalog.channel_bindings_changed'
          AND payload->'bindings'->0->>'id' = ${input.id}
          AND payload->'bindings'->0->>'provider_plugin_id' = ${replacement.id}`;
          expect(updates).toEqual(
            published
              ? [
                  {
                    payload: {
                      bindings: [
                        {
                          id: input.id,
                          provider_plugin_id: replacement.id,
                          config_revision: revision,
                        },
                      ],
                    },
                  },
                ]
              : [],
          );
        },
      );
    } finally {
      await Promise.all([publishDb, editDb, gateDb].map((connection) => connection.close()));
    }
  }));

test("symptom: route content and tokenizer bindings deadlock against concurrent plugin publication", () =>
  withLedgerDb(async (db, url) => {
    const { catalog, channelA, billingPrice, costPrice } = await seedFixture(db);
    const publishDb = createDatabase(url, 1);
    const editDb = createDatabase(url, 1);
    const gateDb = createDatabase(url, 1);
    const content = "f0000000-0000-4000-8000-000000000000";
    const tokenizer = "10000000-0000-4000-8000-000000000000";
    const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
    const changes = (available: boolean) =>
      [tokenizer, content].map((plugin_id) => ({
        before: { plugin_id, available },
        after: { plugin_id, available: true },
      }));
    const model = "gpt-4o";
    try {
      await catalog.upsertPlugin({
        id: content,
        name: "fixture-content-order",
        version: "1",
        capability: "CONTENT",
        kind: "WASM",
        wasm_bytes: wasm,
      });
      await catalog.upsertPlugin({
        id: tokenizer,
        name: "fixture-tokenizer-order",
        version: "1",
        capability: "TOKENIZER",
        kind: "WASM",
        wasm_bytes: wasm,
        manifest: { tokenizer: { provider: "openai", upstream_model: model } },
      });
      const releases = createPluginReleaseRepository(publishDb);
      await releases.publish(releaseAt(await catalog.getEpoch(), changes(false)));
      const command = releaseAt(await catalog.getEpoch(), changes(true));
      const routeId = crypto.randomUUID();
      const input = {
        id: routeId,
        model_name: model,
        upstream_model: model,
        operations: ["chat"] as ["chat"],
        channel_id: channelA.id,
        billing_price_id: billingPrice.id,
        cost_version_id: costPrice.id,
        plugin_pipeline: [{ plugin_id: content, priority: 0 }],
        adapter_overrides: { tokenizer: { plugin_id: tokenizer, mode: "shadow" as const } },
      };
      const [publisher, editor, gate] = await Promise.all([
        backendId(publishDb),
        backendId(editDb),
        backendId(gateDb),
      ]);
      let done: Promise<PromiseSettledResult<unknown>[]> | undefined;
      await gateDb.begin(async (tx) => {
        await tx`LOCK TABLE public.plugin_revocations IN ACCESS EXCLUSIVE MODE`;
        const publish = releases.publish(command);
        void publish.catch(() => undefined);
        await waitForBlock(db, publisher, gate);
        const edit = createCatalogRepository(editDb).upsertRoute(input);
        done = Promise.allSettled([publish, edit]);
        await waitForBlock(db, editor, publisher);
      });
      const outcomes = await done!;
      for (const outcome of outcomes) if (outcome.status === "rejected") throw outcome.reason;
      const [route] = await db`
        SELECT plugin_pipeline, adapter_overrides FROM public.routes WHERE id = ${routeId}
      `;
      expect(route).toEqual({
        plugin_pipeline: [{ plugin_id: content, priority: 0 }],
        adapter_overrides: { tokenizer: { plugin_id: tokenizer, mode: "shadow" } },
      });

      const staged = await catalog.upsertPlugin({
        name: "fixture-staged-content",
        version: "1",
        capability: "CONTENT",
        kind: "WASM",
        wasm_bytes: wasm,
      });
      await verifyEditBeforeRelease(
        db,
        url,
        "public.plugins",
        [
          ...changes(true),
          {
            before: { plugin_id: staged.id, available: false },
            after: { plugin_id: staged.id, available: true },
          },
        ],
        (writer) => createCatalogRepository(writer).upsertRoute({ ...input, priority: 53 }),
        async (published) => {
          expect((await catalog.getPlugin(staged.id))?.enabled).toBe(published);
          expect(
            await db`SELECT priority, plugin_pipeline, adapter_overrides FROM public.routes WHERE id = ${routeId}`,
          ).toEqual([
            {
              priority: 53,
              plugin_pipeline: input.plugin_pipeline,
              adapter_overrides: input.adapter_overrides,
            },
          ]);
        },
      );
    } finally {
      await Promise.all([publishDb, editDb, gateDb].map((connection) => connection.close()));
    }
  }));

async function overlapCatalogWrites<T, U>(
  db: SQL,
  url: string,
  first: (connection: SQL) => Promise<T>,
  second: (connection: SQL) => Promise<U>,
  publicationTarget?: "public.channels" | "public.plugins",
): Promise<[PromiseSettledResult<T>, PromiseSettledResult<U>]> {
  const connections = [
    createDatabase(url, 1),
    createDatabase(url, 1),
    createDatabase(url, 1),
  ] as const;
  const [firstDb, secondDb, gateDb] = connections;
  try {
    const [firstPid, secondPid, gatePid] = await Promise.all(connections.map(backendId));
    let completed: Promise<[PromiseSettledResult<T>, PromiseSettledResult<U>]> | undefined;
    await gateDb.begin(async (tx) => {
      await tx`SELECT id FROM public.config_epoch WHERE id = 1 FOR NO KEY UPDATE`;
      const winner = first(firstDb);
      void winner.catch(() => undefined);
      await waitForBlock(db, firstPid!, gatePid!);
      const contender = second(secondDb);
      completed = Promise.allSettled([winner, contender]);
      await waitForBlock(db, secondPid!, firstPid!);
      if (publicationTarget) {
        const [locks] = await db`SELECT
          bool_or(relation = ${publicationTarget}::regclass AND mode IN ('RowShareLock', 'RowExclusiveLock')) AS target,
          bool_or(relation = 'public.config_epoch'::regclass AND mode = 'RowExclusiveLock') AS writing_epoch
          FROM pg_locks WHERE pid = ${secondPid!} AND granted AND relation IS NOT NULL`;
        expect(locks).toEqual({ target: true, writing_epoch: false });
      }
    });
    return await completed!;
  } finally {
    await Promise.all(connections.map((connection) => connection.close({ timeout: 1 })));
  }
}

async function verifyEditBeforeRelease(
  db: SQL,
  url: string,
  publicationTarget: "public.channels" | "public.plugins",
  changes: PluginReleaseChange[],
  edit: (writer: SQL) => Promise<{ config_epoch: number }>,
  verifyBindings: (published: boolean) => Promise<void>,
) {
  const catalog = createCatalogRepository(db);
  const releases = createPluginReleaseRepository(db);
  const before = await catalog.getEpoch();
  const stale = releaseAt(before, changes);
  const [edited, rejected] = await overlapCatalogWrites(
    db,
    url,
    edit,
    (writer) => createPluginReleaseRepository(writer).publish(stale),
    publicationTarget,
  );
  expect(edited).toMatchObject({ status: "fulfilled", value: { config_epoch: before + 1 } });
  expect(rejected).toMatchObject({
    status: "rejected",
    reason: { code: "plugin_release_conflict" },
  });
  expect(await releases.get(stale.id)).toBeNull();
  expect(await catalog.getEpoch()).toBe(before + 1);
  await verifyBindings(false);

  const fresh = releaseAt(await catalog.getEpoch(), changes);
  const accepted = await releases.publish(fresh);
  expect(accepted).toMatchObject({ id: fresh.id, config_epoch: before + 2, changes });
  expect(await releases.publish(fresh)).toEqual(accepted);
  expect(await releases.get(fresh.id)).toEqual(accepted);
  expect(await catalog.getEpoch()).toBe(before + 2);
  await verifyBindings(true);
}

test.each(["stale_revision", "invalid_plugin_binding"] as const)(
  "property: concurrent creation of the same route evaluates %s against the committed route",
  (code) =>
    withLedgerDb(async (db, url) => {
      const { catalog, channelA, billingPrice, costPrice } = await seedFixture(db);
      const invalidPipeline = code === "invalid_plugin_binding";
      const pipeline = invalidPipeline ? [{ plugin_id: crypto.randomUUID(), priority: 0 }] : [];
      const before = await catalog.getEpoch();
      const id = crypto.randomUUID();
      const input = {
        id,
        model_name: "gpt-4o",
        upstream_model: "first-model",
        operations: ["chat"] as "chat"[],
        channel_id: channelA.id,
        billing_price_id: billingPrice.id,
        cost_version_id: costPrice.id,
      };
      const [created, raced] = await overlapCatalogWrites(
        db,
        url,
        (connection) =>
          createCatalogRepository(connection).upsertRoute({
            ...input,
            enabled: !invalidPipeline,
            plugin_pipeline: pipeline,
            source_revision: 7,
          }),
        (connection) =>
          createCatalogRepository(connection).upsertRoute({
            ...input,
            upstream_model: "second-model",
            enabled: true,
            source_revision: invalidPipeline ? 8 : 6,
          }),
      );
      expect(created).toMatchObject({ status: "fulfilled", value: { source_revision: 7 } });
      expect(raced).toMatchObject({ status: "rejected", reason: { code } });
      expect(await catalog.getEpoch()).toBe(before + 1);
      const [route] = await db`
        SELECT source_revision, upstream_model, enabled, plugin_pipeline FROM public.routes WHERE id = ${id}
      `;
      expect(route).toEqual({
        source_revision: 7,
        upstream_model: "first-model",
        enabled: !invalidPipeline,
        plugin_pipeline: pipeline,
      });
    }),
);

test.each(["stale_revision", "binding_event", "invalid_channel_secret"] as const)(
  "property: concurrent creation of the same channel preserves %s",
  (scenario) =>
    withLedgerDb(async (db, url) => {
      const { accountA, catalog, channelA } = await seedFixture(db);
      const before = await catalog.getEpoch();
      const id = crypto.randomUUID();
      const provider = channelA.provider_plugin_id!;
      const firstBound = scenario === "invalid_channel_secret";
      const common = {
        id,
        account_id: accountA.id,
        name: "concurrent-channel",
        secret_ciphertext: "original-credential",
        rpm: 10,
        concurrency: 2,
      };
      const [created, raced] = await overlapCatalogWrites(
        db,
        url,
        (connection) =>
          createCatalogRepository(connection).upsertChannel({
            ...common,
            kind: firstBound ? "openai" : "unbound-fixture",
            base_url: "https://one.invalid/v1",
            enabled: firstBound,
            source_revision: 7,
          }),
        (connection) =>
          createCatalogRepository(connection).upsertChannel({
            ...common,
            id: id.toUpperCase(),
            kind: "openai",
            base_url: firstBound ? "https://two.invalid/v1" : "https://one.invalid/v1",
            provider_plugin_id: provider,
            source_revision: scenario === "stale_revision" ? 6 : 8,
          }),
      );
      expect(created).toMatchObject({ status: "fulfilled", value: { source_revision: 7 } });
      const binding = scenario === "binding_event";
      if (binding) {
        expect(raced).toMatchObject({
          status: "fulfilled",
          value: { id, provider_plugin_id: provider, source_revision: 8, config_revision: 2 },
        });
      } else {
        expect(raced).toMatchObject({ status: "rejected", reason: { code: scenario } });
      }
      expect(await catalog.getEpoch()).toBe(before + (binding ? 2 : 1));
      const [channel] = await db`
        SELECT source_revision, config_revision::text, base_url, provider_plugin_id
        FROM public.channels WHERE id = ${id}
      `;
      expect(channel).toEqual({
        source_revision: binding ? 8 : 7,
        config_revision: binding ? "2" : "1",
        base_url: "https://one.invalid/v1",
        provider_plugin_id: binding || firstBound ? provider : null,
      });
      const events = await db`
        SELECT payload FROM public.outbox_events
        WHERE kind = 'catalog.channel_bindings_changed' AND payload->'bindings'->0->>'id' = ${id}
      `;
      expect(events).toEqual(
        binding
          ? [{ payload: { bindings: [{ id, provider_plugin_id: provider, config_revision: 2 }] } }]
          : [],
      );
    }),
);
