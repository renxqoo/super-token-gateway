import { expect, test } from "bun:test";
import { createConsoleDrizzle } from "../../apps/console-api/src/db/schema.ts";
import { GatewayClient } from "../../apps/console-api/src/gateway-client.ts";
import { createConsoleSync } from "../../apps/console-api/src/sync.ts";
import {
  applyChannelBindings,
  applyChannelBindingSnapshots,
  readChannelBindingSnapshots,
} from "../../apps/console-api/src/channel-bindings.ts";
import { withConsoleDb } from "./helpers/console-database.ts";

test("property: invalid snapshots cannot consume a config revision needed by a corrected replay", () =>
  withConsoleDb(async (db) => {
    const accountId = crypto.randomUUID();
    const id = crypto.randomUUID();
    const adapter = crypto.randomUUID();
    await db`INSERT INTO public.upstream_accounts (id, name, state, sync_status)
      VALUES (${accountId}::uuid, 'replay', 'ACTIVE', 'SYNCED')`;
    await db`INSERT INTO public.channels (
      id, account_id, name, adapter_version_id, base_url, state, connection_revision,
      provider_binding_revision, desired_revision, synced_revision, sync_status
    ) VALUES (${id}::uuid, ${accountId}::uuid, 'replay', ${adapter}::uuid,
      'https://provider.example', 'PAUSED', 1, 1, 1, 1, 'SYNCED')`;
    const gateway = new GatewayClient({ baseUrl: "https://gateway.example", tokens: {} });
    const sync = createConsoleSync(db, createConsoleDrizzle(db), gateway, undefined);
    const binding = { id, adapter_version_id: adapter, config_revision: 2, source_revision: 1 };
    for (const lifecycle of [
      {},
      { state: "ACTIVE", connection_revision: 2, verified_connection_revision: null },
      { state: "PAUSED", connection_revision: 2, verified_connection_revision: 1 },
    ]) {
      await sync.refreshChannelBindingSnapshots([{ ...binding, ...lifecycle }]);
      const [row] =
        await db`SELECT provider_binding_revision::int FROM public.channels WHERE id = ${id}::uuid`;
      expect(row.provider_binding_revision, JSON.stringify(lifecycle)).toBe(1);
    }
    await sync.refreshChannelBindingSnapshots([
      { ...binding, state: "ACTIVE", connection_revision: 2, verified_connection_revision: 2 },
    ]);
    const [row] =
      await db`SELECT state, provider_binding_revision::int FROM public.channels WHERE id = ${id}::uuid`;
    expect(row).toMatchObject({ state: "ACTIVE", provider_binding_revision: 2 });
  }, 2026121401));

test("property: advancing a connection during pending sync cannot reuse verification or abort the snapshot batch", () =>
  withConsoleDb(async (db) => {
    const accountId = crypto.randomUUID();
    const adapter = crypto.randomUUID();
    await db`INSERT INTO public.upstream_accounts (id, name, state, sync_status)
      VALUES (${accountId}::uuid, 'recovery', 'ACTIVE', 'SYNCED')`;
    const updates = [];
    for (const sync of ["PENDING", "FAILED", "SYNCED"]) {
      for (const state of ["ACTIVE", "PAUSED"] as const) {
        const id = crypto.randomUUID();
        await db`INSERT INTO public.channels (
          id, account_id, name, adapter_version_id, base_url, state, connection_revision,
          verified_connection_revision, provider_binding_revision, desired_revision, synced_revision, sync_status
        ) VALUES (
          ${id}::uuid, ${accountId}::uuid, ${sync + state}, ${adapter}::uuid,
          'https://provider.example', 'ACTIVE', 1, 1, 1, 2, ${sync === "SYNCED" ? 2 : 1}, ${sync}
        )`;
        const revision = sync === "SYNCED" ? Number.MAX_SAFE_INTEGER : 2;
        updates.push({
          id,
          adapter_version_id: adapter,
          config_revision: 3,
          source_revision: 2,
          state,
          connection_revision: revision,
          verified_connection_revision: state === "ACTIVE" ? revision : null,
        });
      }
    }
    await applyChannelBindingSnapshots(db, updates);
    await applyChannelBindingSnapshots(
      db,
      updates.map((item) => ({
        ...item,
        config_revision: 2,
        connection_revision: 1,
        state: "ACTIVE",
        verified_connection_revision: 1,
      })),
    );
    const rows =
      await db`SELECT name, state, connection_revision::text, verified_connection_revision::text,
      provider_binding_revision::int, sync_status FROM public.channels WHERE account_id = ${accountId}::uuid`;
    expect(rows).toHaveLength(updates.length);
    for (const row of rows) {
      const active = row.name === "SYNCEDACTIVE";
      expect(row, row.name).toMatchObject({
        state: active ? "ACTIVE" : "PAUSED",
        connection_revision: row.name.startsWith("SYNCED") ? "9007199254740991" : "2",
        verified_connection_revision: active ? "9007199254740991" : null,
        provider_binding_revision: 3,
        sync_status: row.name.replace(/(ACTIVE|PAUSED)$/, ""),
      });
    }
  }, 2026121401));

test("property: applyChannelBindingSnapshots and applyChannelBindings preserve verified ACTIVE channels across pull-only and push sync sequences (seed 20261214)", () =>
  withConsoleDb(async (conDb) => {
    const accountId = crypto.randomUUID();
    const channelId = crypto.randomUUID();
    const initialAdapter = crypto.randomUUID();
    await conDb`
      INSERT INTO public.upstream_accounts (id, name, state, sync_status)
      VALUES (${accountId}::uuid, 'prop-upstream', 'ACTIVE', 'SYNCED')
    `;
    await conDb`
      INSERT INTO public.channels (
        id, account_id, name, adapter_version_id, base_url, state,
        connection_revision, verified_connection_revision, provider_binding_revision,
        desired_revision, synced_revision, adapter_config, sync_status
      )
      VALUES (
        ${channelId}::uuid, ${accountId}::uuid, 'prop-ch', ${initialAdapter}::uuid,
        'https://provider.example', 'ACTIVE', 1, 1, 1, 1, 1, '{}'::jsonb, 'SYNCED'
      )
    `;

    let state = 20261214 >>> 0;
    const nextRand = () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
    };

    let expectedAdapter = initialAdapter;
    let expectedState: "ACTIVE" | "PAUSED" = "ACTIVE";
    let expectedConnRev = 1;
    let expectedVerifiedRev: number | null = 1;
    let expectedBindingRev = 1;

    for (let step = 0; step < 30; step++) {
      const mode = Math.floor(nextRand() * 4);
      const nextAdapter = crypto.randomUUID();
      if (mode === 0) {
        const staleRev = Math.max(1, expectedBindingRev - Math.floor(nextRand() * 2));
        const snapshots = readChannelBindingSnapshots([
          {
            id: channelId,
            adapter_version_id: nextAdapter,
            config_revision: staleRev,
            state: "PAUSED",
            connection_revision: expectedConnRev + 5,
            verified_connection_revision: null,
            source_revision: 1,
          },
        ]);
        expect(snapshots).toHaveLength(1);
        await applyChannelBindingSnapshots(conDb, snapshots);
      } else if (mode === 1) {
        expectedBindingRev += 1;
        const preserve = nextRand() < 0.6;
        expectedAdapter = nextAdapter;
        if (!preserve) {
          expectedState = "PAUSED";
          expectedVerifiedRev = null;
        }
        await applyChannelBindings(conDb, [
          {
            id: channelId,
            adapter_version_id: nextAdapter,
            config_revision: expectedBindingRev,
            ...(preserve ? { preserve_verification: true } : {}),
          },
        ]);
      } else if (mode === 2) {
        expectedBindingRev += 1;
        expectedAdapter = nextAdapter;
        expectedState = "ACTIVE";
        expectedConnRev += 1;
        expectedVerifiedRev = expectedConnRev;
        const snapshots = readChannelBindingSnapshots([
          {
            id: channelId,
            adapter_version_id: nextAdapter,
            config_revision: expectedBindingRev,
            state: expectedState,
            connection_revision: expectedConnRev,
            verified_connection_revision: expectedVerifiedRev,
            source_revision: 1,
          },
        ]);
        expect(snapshots).toHaveLength(1);
        await applyChannelBindingSnapshots(conDb, snapshots);
      } else {
        expectedBindingRev += 1;
        expectedAdapter = nextAdapter;
        expectedState = "PAUSED";
        expectedConnRev += 1;
        expectedVerifiedRev = null;
        const snapshots = readChannelBindingSnapshots([
          {
            id: channelId,
            adapter_version_id: nextAdapter,
            config_revision: expectedBindingRev,
            state: expectedState,
            connection_revision: expectedConnRev,
            verified_connection_revision: null,
            source_revision: 1,
          },
        ]);
        expect(snapshots).toHaveLength(1);
        await applyChannelBindingSnapshots(conDb, snapshots);
      }

      const [row] = await conDb`
        SELECT adapter_version_id::text, state, connection_revision::int,
          verified_connection_revision::int, provider_binding_revision::int
        FROM public.channels WHERE id = ${channelId}::uuid
      `;
      expect(row, `step=${step} mode=${mode}`).toEqual({
        adapter_version_id: expectedAdapter,
        state: expectedState,
        connection_revision: expectedConnRev,
        verified_connection_revision: expectedVerifiedRev,
        provider_binding_revision: expectedBindingRev,
      });
    }
  }, 2026121401));

function* snapshotCases(adapter: string, replacement: string) {
  const lifecycles = [
    ["ACTIVE", true],
    ["PAUSED", false],
    ["PAUSED", true],
    ["DRAFT", false],
  ] as const;
  for (const [state, verified] of lifecycles)
    for (const sync of ["SYNCED", "PENDING", "FAILED"])
      for (const source_revision of [1, 2])
        for (const config_revision of [1, 2, 3])
          for (const connection_revision of [1, 2, 3])
            for (const adapter_version_id of [adapter, replacement])
              for (const [remote, proof] of lifecycles) {
                const id = crypto.randomUUID();
                yield {
                  id,
                  state,
                  verified: verified ? 2 : null,
                  sync,
                  update: {
                    id,
                    adapter_version_id,
                    source_revision,
                    config_revision,
                    connection_revision,
                    state: remote,
                    verified_connection_revision: proof ? connection_revision : null,
                  },
                };
              }
}

test("property: replay cannot change an applied channel, revive stale proof, or promote an unsynced channel", () =>
  withConsoleDb(async (db) => {
    const account = crypto.randomUUID();
    const adapter = crypto.randomUUID();
    const cases = [...snapshotCases(adapter, crypto.randomUUID())];
    await db`INSERT INTO public.upstream_accounts(id, name, state, sync_status)
      VALUES (${account}::uuid, 'lifecycle', 'ACTIVE', 'SYNCED')`;
    await db`INSERT INTO public.channels (
        id, account_id, name, adapter_version_id, base_url, state, connection_revision,
        verified_connection_revision, provider_binding_revision, desired_revision, synced_revision, sync_status
      ) SELECT id, ${account}::uuid, id::text, ${adapter}::uuid, 'https://provider.example',
          state, 2, verified, 2, 2, CASE WHEN sync = 'SYNCED' THEN 2 ELSE 1 END, sync
        FROM jsonb_to_recordset(${JSON.stringify(cases)}::text::jsonb)
          AS fixture(id uuid, state text, verified bigint, sync text)`;
    const snapshots = readChannelBindingSnapshots(cases.map(({ update }) => update));
    expect(snapshots).toHaveLength(1728);
    const read = async () => [
      ...(await db`SELECT id::text, state, connection_revision::int AS rev,
        verified_connection_revision::int AS proof, sync_status,
        provider_binding_revision::int AS cfg, adapter_version_id::text AS adapter, updated_at::text AS stamp
        FROM public.channels WHERE account_id = ${account}::uuid ORDER BY id`),
    ];
    const before = new Map((await read()).map((row) => [row.id, row]));
    await applyChannelBindingSnapshots(db, snapshots);
    const applied = await read();
    await applyChannelBindingSnapshots(db, snapshots.toReversed());
    expect(await read()).toEqual(applied);
    const results = new Map(applied.map((row) => [row.id, row]));
    expect(results.size).toBe(cases.length);
    for (const sample of cases) {
      const { id, state, sync, update } = sample;
      const row = results.get(id);
      const context = JSON.stringify(sample);
      if (update.config_revision <= 2) {
        expect(row, context).toEqual(before.get(id));
        continue;
      }
      expect(row, context).toMatchObject({
        sync_status: sync,
        cfg: 3,
        adapter: update.adapter_version_id,
        rev: update.connection_revision === 3 ? 3 : 2,
      });
      if (row.state === "ACTIVE" || row.proof !== null) expect(row.proof, context).toBe(row.rev);
      if (sync === "SYNCED" && update.source_revision === 2 && update.connection_revision >= 2) {
        expect(row, context).toMatchObject({
          state: update.state,
          proof: update.verified_connection_revision,
        });
      } else {
        if (state !== "ACTIVE") expect(row.state, context).not.toBe("ACTIVE");
        if (update.connection_revision === 3) expect(row.proof, context).toBeNull();
      }
    }
  }, 2026121401));
