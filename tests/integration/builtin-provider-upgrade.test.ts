import { expect, test } from "bun:test";
import type { SQL } from "bun";
import {
  assertSchemaVersion,
  createCatalogRepository,
  createPluginReleaseRepository,
  migrate,
  SCHEMA_VERSION,
} from "@gateway/ledger";
import {
  createConsoleDatabase,
  migrateConsoleDb,
  CONSOLE_SCHEMA_VERSION,
} from "@gateway/console-api";
import { builtinProviderRevisionId, getBuiltinProvider } from "@gateway/plugin-engine";
import gatewayManifest from "../../packages/ledger/src/migrations/manifest.json";
import consoleManifest from "../../apps/console-api/src/db/migrations/manifest.json";
import { withLedgerDb } from "./ledger-fixture.ts";

const oldOpenai = "4f08eb09-7967-5719-8323-10e3d951253b";
const oldAnthropic = "6ca156f2-6757-5490-8efd-90aa65c438fe";
const newOpenai = builtinProviderRevisionId(getBuiltinProvider("openai")!.digest);
const newAnthropic = builtinProviderRevisionId(getBuiltinProvider("anthropic")!.digest);

async function migrateGatewayThrough(db: SQL, version: number): Promise<void> {
  const root = new URL("../../packages/ledger/src/database.ts", import.meta.url);
  await db.begin(async (tx) => {
    for (const migration of gatewayManifest.migrations.filter(
      (entry) => entry.version <= version,
    )) {
      for (const { path } of migration.files)
        await tx.unsafe(await Bun.file(new URL(path, root)).text());
      const checksum = new Bun.CryptoHasher("sha256")
        .update(JSON.stringify(migration))
        .digest("hex");
      await tx`INSERT INTO public.schema_migrations (version, checksum, manifest)
    VALUES (${migration.version}, ${checksum}, ${migration}::jsonb)`;
    }
  });
}

test("symptom: upgrading channels with no binding event leaves the Console projection without a baseline", () =>
  withLedgerDb(
    async (db) => {
      const catalog = createCatalogRepository(db);
      const account = await catalog.upsertUpstreamAccount({ name: "projection-upgrade" });
      const input = {
        account_id: account.id,
        name: "projection-upgrade",
        kind: "openai" as const,
        base_url: "https://projection.invalid",
        secret_ciphertext: "fixture",
        concurrency: 10,
        rpm: 11,
      };
      const created = await catalog.upsertChannel(input);
      const channel = await catalog.upsertChannel({ ...input, id: created.id, rpm: 12 });
      expect(
        await db`SELECT seq FROM public.outbox_events WHERE kind = 'catalog.channel_bindings_changed'`,
      ).toEqual([]);
      await migrate(db);
      await migrate(db);
      expect(
        await db`SELECT payload FROM public.outbox_events WHERE kind = 'catalog.channel_bindings_changed'`,
      ).toEqual([
        {
          payload: {
            bindings: [
              {
                id: channel.id,
                provider_plugin_id: channel.provider_plugin_id,
                config_revision: channel.config_revision,
              },
            ],
          },
        },
      ]);
    },
    (db) => migrateGatewayThrough(db, 2026112907),
  ));

test("Gateway upgrade records the current revision for pending video tasks and preserves completed results", () =>
  withLedgerDb(
    async (db) => {
      const catalog = createCatalogRepository(db);
      const owner = await catalog.upsertBillingAccount({
        name: "historical-video",
        currency: "USD",
        rpm: 12,
        tpm: 100,
        concurrency: 2,
      });
      const supplier = await catalog.upsertUpstreamAccount({ name: "video-supplier" });
      const channel = await catalog.upsertChannel({
        account_id: supplier.id,
        name: "historical-video-channel",
        kind: "openai",
        provider_plugin_id: newOpenai,
        base_url: "https://historical-video.invalid",
        secret_ciphertext: "fixture-encrypted",
        rpm: 12,
        concurrency: 2,
      });
      await db`INSERT INTO public.async_tasks
          (id, request_id, billing_account_id, channel_id, model, operation, upstream_task_id, status, result_json)
        VALUES
          ('vid_pending', ${crypto.randomUUID()}, ${owner.id}, ${channel.id}, 'video', 'videos', 'job-1', 'PROCESSING', '{"progress":35}'),
          ('vid_done', ${crypto.randomUUID()}, ${owner.id}, ${channel.id}, 'video', 'videos', 'job-2', 'SUCCEEDED', '{"progress":100}')`;
      await migrate(db);
      expect(
        await db`SELECT id, provider_plugin_id, status, result_json FROM public.async_tasks ORDER BY id`,
      ).toEqual([
        {
          id: "vid_done",
          provider_plugin_id: null,
          status: "SUCCEEDED",
          result_json: { progress: 100 },
        },
        {
          id: "vid_pending",
          provider_plugin_id: newOpenai,
          status: "PROCESSING",
          result_json: { progress: 35 },
        },
      ]);
    },
    (db) => migrateGatewayThrough(db, 2026112904),
  ));

test.each([2026112902, 2026112903])(
  "Gateway migrates pinned builtin channels and retires v1 from schema %s",
  (version) =>
    withLedgerDb(
      async (db) => {
        await migrateGatewayThrough(db, version);
        const catalog = createCatalogRepository(db);
        const account = await catalog.upsertUpstreamAccount({ name: "provider-upgrade" });
        const adapter = { path_override: "/override" };
        const openai = await catalog.upsertChannel({
          account_id: account.id,
          name: "openai-existing",
          kind: "openai",
          provider_plugin_id: oldOpenai,
          base_url: "https://openai.invalid",
          secret_ciphertext: "fixture-encrypted",
          rpm: 12,
          concurrency: 3,
          source_revision: 5,
          adapter_config: adapter,
        });
        const anthropic = await catalog.upsertChannel({
          account_id: account.id,
          name: "anthropic-disabled",
          kind: "anthropic",
          provider_plugin_id: oldAnthropic,
          base_url: "https://anthropic.invalid",
          secret_ciphertext: "fixture-disabled",
          rpm: 12,
          concurrency: 3,
          enabled: false,
        });
        const other = await catalog.upsertChannel({
          account_id: account.id,
          name: "compatible-api",
          kind: "openai_compatible",
          base_url: "https://other.invalid",
          secret_ciphertext: "fixture-other",
          rpm: 12,
          concurrency: 3,
        });
        await db`UPDATE public.plugins SET enabled = false WHERE id = ${oldAnthropic}`;
        await db`INSERT INTO public.plugin_revocations (plugin_id, actor, reason, config_epoch)
      VALUES (${oldAnthropic}, 'operator', 'fixture revoke', 1)`;
        const releaseId = crypto.randomUUID();
        const changes = [
          {
            before: { channel_id: openai.id, provider_plugin_id: oldOpenai },
            after: { channel_id: openai.id, provider_plugin_id: oldOpenai },
          },
        ];
        await db`INSERT INTO public.config_releases (id, actor, config_epoch, request_digest, changes)
      VALUES (${releaseId}, 'operator', 1, ${"0".repeat(64)}, ${JSON.stringify(changes)}::text::jsonb)`;

        const [before] = await db`SELECT version::int, lineage_token FROM public.config_epoch`;
        await migrate(db);
        expect(await assertSchemaVersion(db)).toBe(SCHEMA_VERSION);

        const migrated = await db`SELECT id, provider_plugin_id, enabled, source_revision,
      config_revision::int, secret_ciphertext, adapter_config FROM public.channels ORDER BY name`;
        expect(migrated).toEqual([
          {
            id: anthropic.id,
            provider_plugin_id: newAnthropic,
            enabled: false,
            source_revision: 0,
            config_revision: 2,
            secret_ciphertext: "fixture-disabled",
            adapter_config: {},
          },
          {
            id: other.id,
            provider_plugin_id: other.provider_plugin_id,
            enabled: true,
            source_revision: 0,
            config_revision: 1,
            secret_ciphertext: "fixture-other",
            adapter_config: {},
          },
          {
            id: openai.id,
            provider_plugin_id: newOpenai,
            enabled: true,
            source_revision: 5,
            config_revision: 2,
            secret_ciphertext: "fixture-encrypted",
            adapter_config: adapter,
          },
        ]);
        expect(
          await db`SELECT id FROM public.plugins WHERE id IN (${oldOpenai}, ${oldAnthropic})`,
        ).toEqual([]);
        expect(await db`SELECT plugin_id, actor, reason FROM public.plugin_revocations`).toEqual([
          { plugin_id: oldAnthropic, actor: "operator", reason: "fixture revoke" },
        ]);
        await expect(
          createPluginReleaseRepository(db).revoke(oldAnthropic, "another-operator", "retry"),
        ).resolves.toMatchObject({
          plugin_id: oldAnthropic,
          actor: "operator",
          reason: "fixture revoke",
        });
        expect(
          await db`SELECT changes FROM public.config_releases WHERE id = ${releaseId}`,
        ).toEqual([{ changes }]);
        await expect(
          catalog.upsertPlugin({
            id: oldOpenai,
            name: "different-revision",
            version: "1",
            capability: "PROVIDER",
            kind: "DECLARATIVE",
            provider_config: getBuiltinProvider("openai")!.provider_config,
          }),
        ).rejects.toMatchObject({
          cause: {
            errno: "23505",
            message: "Plugin revision identifier has been retired",
          },
        });
        await expect(db`INSERT INTO public.plugin_revocations (plugin_id, actor, reason, config_epoch)
      VALUES (${oldOpenai}, 'operator', 'absent revision', 1)`).rejects.toThrow(
          /plugin revision does not exist/i,
        );
        const [after] = await db`SELECT version::int, lineage_token FROM public.config_epoch`;
        expect(after!.version).toBe(before!.version + 1);
        expect(after!.lineage_token).not.toBe(before!.lineage_token);
        await migrate(db);
        expect(await db`SELECT version::int, lineage_token FROM public.config_epoch`).toEqual([
          after,
        ]);
      },
      async () => {},
    ),
);

test("symptom: an existing custom version label prevents builtin Provider upgrade", () =>
  withLedgerDb(
    async (db) => {
      const existing = await createCatalogRepository(db).upsertPlugin({
        name: "openai",
        version: "builtin:1.1.0",
        capability: "PROVIDER",
        kind: "DECLARATIVE",
        provider_config: {
          base_dialect: "openai_chat",
          usage_dialect: "custom",
          auth: { scheme: "none" },
          endpoints: { chat: { path: "/private-chat" } },
        },
      });
      await migrate(db);
      const rows =
        await db`SELECT id, version, provider_config, builtin FROM public.plugins WHERE name = 'openai' ORDER BY builtin`;
      expect(rows).toEqual([
        {
          id: existing.id,
          version: "builtin:1.1.0",
          provider_config: existing.provider_config,
          builtin: false,
        },
        {
          id: newOpenai,
          version: "builtin:1.1.0+1",
          provider_config: getBuiltinProvider("openai")!.provider_config,
          builtin: true,
        },
      ]);
    },
    (db) => migrateGatewayThrough(db, 2026112902),
  ));

test("a pre-existing revision occupying the canonical builtin UUID aborts before changing the old catalog", () =>
  withLedgerDb(
    async (db) => {
      await createCatalogRepository(db).upsertPlugin({
        id: newOpenai,
        name: "independent-provider",
        version: "1",
        capability: "PROVIDER",
        kind: "DECLARATIVE",
        provider_config: getBuiltinProvider("openai")!.provider_config,
      });
      await expect(migrate(db)).rejects.toThrow(/reserved builtin Provider identifier/i);
      expect(
        await db`SELECT id, name FROM public.plugins WHERE id IN (${oldOpenai}, ${newOpenai}, ${newAnthropic}) ORDER BY name`,
      ).toEqual([
        { id: newOpenai, name: "independent-provider" },
        { id: oldOpenai, name: "openai" },
      ]);
    },
    (db) => migrateGatewayThrough(db, 2026112902),
  ));

test("Console migrates desired and synced builtin channel identifiers", () =>
  withLedgerDb(
    async (_, url) => {
      const db = createConsoleDatabase(url, 2);
      try {
        const root = new URL("../../apps/console-api/src/db/migrate.ts", import.meta.url);
        await db.begin(async (tx) => {
          await tx`CREATE TABLE public.console_schema_migrations (
          version INTEGER PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )`;
          for (const migration of consoleManifest.migrations.filter(
            (entry) => entry.version <= 2026112901,
          )) {
            await tx.unsafe(await Bun.file(new URL(migration.path, root)).text());
            await tx`INSERT INTO public.console_schema_migrations (version, checksum)
            VALUES (${migration.version}, ${migration.checksum})`;
          }
        });

        const accountId = crypto.randomUUID();
        const independent = crypto.randomUUID();
        await db`INSERT INTO public.upstream_accounts (id, name) VALUES (${accountId}, 'provider-upgrade')`;
        await db`INSERT INTO public.channels
        (id, account_id, name, kind, base_url, provider_plugin_id, desired_revision, synced_revision, sync_status, enabled)
        VALUES
        (gen_random_uuid(), ${accountId}, 'a-pending', 'openai', 'https://openai.invalid', ${oldOpenai}, 1, 0, 'PENDING', true),
        (gen_random_uuid(), ${accountId}, 'b-synced', 'anthropic', 'https://anthropic.invalid', ${oldAnthropic}, 3, 3, 'SYNCED', false),
        (gen_random_uuid(), ${accountId}, 'c-custom', 'openai', 'https://custom.invalid', ${independent}, 1, 0, 'PENDING', true)`;
        expect(await migrateConsoleDb(db)).toBe(CONSOLE_SCHEMA_VERSION);
        expect(
          await db`SELECT name, provider_plugin_id, desired_revision, synced_revision, sync_status, enabled
        FROM public.channels ORDER BY name`,
        ).toEqual([
          {
            name: "a-pending",
            provider_plugin_id: newOpenai,
            desired_revision: 1,
            synced_revision: 0,
            sync_status: "PENDING",
            enabled: true,
          },
          {
            name: "b-synced",
            provider_plugin_id: newAnthropic,
            desired_revision: 3,
            synced_revision: 3,
            sync_status: "SYNCED",
            enabled: false,
          },
          {
            name: "c-custom",
            provider_plugin_id: independent,
            desired_revision: 1,
            synced_revision: 0,
            sync_status: "PENDING",
            enabled: true,
          },
        ]);
      } finally {
        await db.close();
      }
    },
    async () => {},
  ));
