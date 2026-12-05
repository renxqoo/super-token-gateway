import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { internalCall, makeConfig } from "./gateway-fixture.ts";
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
import {
  builtinProviderRevisionId,
  getBuiltinProvider,
  mergeOverridesForResolved,
  renderEndpointUrl,
  resolvePinnedProviderPlugin,
  upstreamProtocolFor,
} from "@gateway/plugin-engine";
import consoleManifest from "../../apps/console-api/src/db/migrations/manifest.json";
import { migrateGatewayThrough, withLedgerDb } from "./ledger-fixture.ts";

const oldOpenai = "4f08eb09-7967-5719-8323-10e3d951253b";
const oldAnthropic = "6ca156f2-6757-5490-8efd-90aa65c438fe";
const newOpenai = builtinProviderRevisionId(getBuiltinProvider("openai")!.digest);
const newAnthropic = builtinProviderRevisionId(getBuiltinProvider("anthropic")!.digest);
const oldGemini = "db2b9ec8-ec60-5fca-8a06-5890e0070e8d";
const newGemini = builtinProviderRevisionId(getBuiltinProvider("gemini")!.digest);
const oldMiniMax = "1f6add9d-08fb-5ed2-8da3-fa160682728c";
const oldDeepSeek = "9a785c81-d569-5e03-8731-2813ee7cbdd6";
const newDeepSeek = builtinProviderRevisionId(getBuiltinProvider("deepseek")!.digest);
const newMiniMax = builtinProviderRevisionId(getBuiltinProvider("minimax")!.digest);

test("migrated declarative revisions accept identical registration and reject changed content", () =>
  withLedgerDb(
    async (db) => {
      const catalog = createCatalogRepository(db);
      const original = await catalog.upsertPlugin({
        name: "upgrade-replay",
        version: "v1",
        capability: "PROVIDER",
        kind: "DECLARATIVE",
        provider_config: {
          base_dialect: "openai_chat",
          usage_dialect: "openai",
          auth: { scheme: "azure_key" },
          endpoints: { default: { path: "/query" } },
        },
      });
      await migrateGatewayThrough(db, 2026120101, 2026113002);
      const id = await catalog.getProviderReplacement(original.id);
      await migrate(db);
      await migrate(db);
      if (!id) throw new Error("Missing replacement");
      const replacement = await catalog.getPlugin(id);
      if (!replacement?.provider_config) throw new Error("Missing replacement configuration");
      const epoch = (await catalog.loadSnapshot()).epoch;
      for (const explicitId of [false, true]) {
        const input = {
          ...(explicitId ? { id } : {}),
          name: replacement.name,
          version: replacement.version,
          kind: replacement.kind,
          capability: replacement.capability,
          provider_config: replacement.provider_config,
          manifest: replacement.manifest,
        };
        expect(await catalog.upsertPlugin(input)).toMatchObject({
          id,
          digest: replacement.digest,
          config_epoch: epoch,
        });
        await expect(
          catalog.upsertPlugin({ ...input, manifest: { window_bytes: 17 } }),
        ).rejects.toMatchObject({ code: "plugin_revision_conflict" });
      }
      expect((await catalog.loadSnapshot()).epoch).toBe(epoch);
      await expect(
        db`UPDATE public.plugins SET version = 'unexpected' WHERE id = ${id}::uuid`,
      ).rejects.toMatchObject({ errno: "23514" });
    },
    (db) => migrateGatewayThrough(db, 2026113002),
  ));

test("maximum-size historical profiles, budgets and expanded stream paths survive a Gateway catalog write", () =>
  withLedgerDb(
    async (db, url) => {
      const catalog = createCatalogRepository(db);
      const profile = {
        reasoning: {
          kind: "budget" as const,
          minimum: 1,
          can_disable: false,
          budgets: Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`effort${i}`, i + 1])),
        },
      };
      const models = Object.fromEntries(
        Array.from({ length: 128 }, (_, i) => [`custom-${i}`, profile]),
      );
      const path = "/" + "${stream_action}".repeat(31) + "x".repeat(15);
      const plugin = await catalog.upsertPlugin({
        name: "upgrade-limits",
        version: "v1",
        kind: "DECLARATIVE",
        capability: "PROVIDER",
        provider_config: {
          base_dialect: "gemini",
          usage_dialect: "gemini",
          auth: { scheme: "none" },
          endpoints: { default: { path } },
          model_profiles: models,
        },
      });
      await db`UPDATE public.plugins SET enabled = true WHERE id = ${plugin.id}`;
      const account = await catalog.upsertUpstreamAccount({ name: "limits" });
      const channel = await catalog.upsertChannel({
        name: "limits",
        kind: "custom",
        account_id: account.id,
        base_url: "https://provider.invalid",
        rpm: 20,
        concurrency: 2,
        secret_ciphertext: "fixture",
        provider_plugin_id: plugin.id,
        adapter_config: { model_profile: profile, path_override: path },
      });
      await migrate(db);
      const runtime = createGatewayRuntime({ db, config: { ...makeConfig(), databaseUrl: url } });
      try {
        await runtime.start();
        const snapshot = runtime.snapshot.get();
        const migrated = snapshot.channels.get(channel.id)!;
        const provider = snapshot.plugins.get(migrated.provider_plugin_id!)!;
        const registered = await internalCall(runtime.internalApp, "PUT", "/internal/v1/plugins", {
          name: "copied-limits",
          version: "1",
          kind: "DECLARATIVE",
          capability: "PROVIDER",
          provider_config: provider.provider_config,
        });
        expect(registered.status, JSON.stringify(registered.data.error)).toBe(200);
        const saved = await internalCall(runtime.internalApp, "PUT", "/internal/v1/channels", {
          id: channel.id,
          name: channel.name,
          kind: channel.kind,
          account_id: account.id,
          base_url: channel.base_url,
          adapter_config: migrated.adapter_config,
          provider_plugin_id: migrated.provider_plugin_id,
          rpm: 21,
          concurrency: 2,
        });
        expect(saved.status, JSON.stringify(saved.data.error)).toBe(200);
        expect(saved.data.adapter_config).toEqual(migrated.adapter_config);
      } finally {
        await runtime.close();
      }
    },
    (db) => migrateGatewayThrough(db, 2026113002),
  ));

test("upgrading pinned providers preserves explicit model and cache behavior in new revisions", () =>
  withLedgerDb(
    async (db) => {
      const catalog = createCatalogRepository(db);
      const supplier = await catalog.upsertUpstreamAccount({ name: "provider-specializations" });
      const customGemini = await catalog.upsertPlugin({
        name: "custom-gemini",
        version: "1.0.0",
        capability: "PROVIDER",
        kind: "DECLARATIVE",
        provider_config: {
          base_dialect: "gemini",
          usage_dialect: "gemini",
          auth: { scheme: "none" },
          endpoints: { default: { path: "/custom/${encoded_model}:${stream_action}" } },
          model_profiles: {
            "custom-budget": {
              reasoning: {
                kind: "budget",
                minimum: 128,
                budgets: { low: 768 },
                can_disable: false,
              },
            },
            "*": { reasoning: { kind: "level", values: ["low"] } },
            "gemini-4-carbon": { reasoning: { kind: "level", values: ["high"] } },
          },
        },
      });
      const legacyAzure = await catalog.upsertPlugin({
        name: "custom-azure",
        version: "1.0.0",
        capability: "PROVIDER",
        kind: "DECLARATIVE",
        provider_config: {
          base_dialect: "openai_chat",
          usage_dialect: "openai",
          auth: { scheme: "azure_key" },
          endpoints: { default: { path: "/custom" } },
          async_task_config: { query_path: "/jobs/${task_id}" },
        },
      });
      const legacyUsage = await catalog.upsertPlugin({
        name: "custom-cache",
        version: "1.0.0",
        capability: "PROVIDER",
        kind: "DECLARATIVE",
        provider_config: {
          base_dialect: "openai_chat",
          usage_dialect: "openai",
          auth: { scheme: "none" },
          endpoints: {
            chat: { path: "/v1/text/chatcompletion_v2" },
            responses: { path: "/v1/text/chatcompletion_v2?client=alternate" },
          },
          usage_aliases: [
            { target: "cached_input_tokens", source_path: "usage.prompt_cache_hit_tokens" },
          ],
        },
      });
      await db`UPDATE public.plugins SET enabled = true WHERE id IN (${customGemini.id}, ${legacyUsage.id}, ${legacyAzure.id})`;
      const channels = await Promise.all(
        [oldGemini, customGemini.id, legacyUsage.id, legacyAzure.id, oldMiniMax].map(
          (provider_plugin_id, index) =>
            catalog.upsertChannel({
              account_id: supplier.id,
              name: "upgrade-" + index,
              kind: "custom",
              provider_plugin_id,
              base_url: "https://provider.invalid",
              secret_ciphertext: "encrypted-fixture",
              rpm: 25,
              concurrency: 2,
              ...(index === 1 || index === 2
                ? { adapter_config: { path_override: "/v1/text/chatcompletion_v2#legacy" } }
                : index === 0
                  ? {
                      adapter_config: {
                        path_override: "/gateway/${encoded_model}:${stream_action}",
                      },
                    }
                  : {}),
            }),
        ),
      );
      const ownerId = crypto.randomUUID();
      await db`
        INSERT INTO public.billing_accounts (id, name, currency, rpm, tpm, concurrency, enabled)
        VALUES (${ownerId}, 'provider-upgrade-owner', 'USD', 10, 100, 2, true)
      `;
      const owner = { id: ownerId };
      await db`INSERT INTO public.async_tasks
        (id, request_id, billing_account_id, channel_id, provider_plugin_id, model, operation, upstream_task_id, status)
        VALUES
          ('legacy-queued', gen_random_uuid(), ${owner.id}, ${channels[3]!.id}, ${legacyAzure.id}, 'video', 'videos', 'job-1', 'QUEUED'),
          ('legacy-done', gen_random_uuid(), ${owner.id}, ${channels[3]!.id}, ${legacyAzure.id}, 'video', 'videos', 'job-2', 'SUCCEEDED')`;
      const [epochRow] = await db<{ version: string | number }[]>`
        SELECT version FROM public.config_epoch WHERE id = 1
      `;
      const epoch = Number(epochRow!.version);
      await migrate(db);
      await migrate(db);
      const after = await catalog.loadSnapshot();
      expect(after.epoch).toBe(epoch + 2);
      const bindings = Array.from(after.channels.values()).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      for (const [index, expected] of [
        [1, "gemini"],
        [2, "chat"],
      ] as const) {
        const channel = bindings[index]!;
        const provider = resolvePinnedProviderPlugin(channel.provider_plugin_id!, after)!;
        const overrides = mergeOverridesForResolved(provider, "fixture", channel.adapter_config);
        expect(
          upstreamProtocolFor(
            provider,
            "responses",
            "fixture",
            false,
            overrides.path_override,
            overrides.query_params,
            overrides.upstream_protocol,
          ),
        ).toBe(expected);
      }
      for (const [index, prefix] of [
        [0, "/gateway"],
        [1, "/custom"],
      ] as const) {
        const channel = bindings[index]!;
        const provider = resolvePinnedProviderPlugin(channel.provider_plugin_id!, after);
        if (provider?.kind !== "DECLARATIVE") throw new Error("Expected declarative provider");
        for (const [isStream, method] of [
          [false, "generateContent"],
          [true, "streamGenerateContent"],
        ] as const) {
          const url = renderEndpointUrl({
            baseUrl: "https://provider.invalid",
            config: provider.config,
            operation: "gemini",
            upstreamModel: "fixture",
            isStream,
            ...(index === 0 ? { pathOverride: channel.adapter_config.path_override } : {}),
          });
          expect(url.pathname).toBe(`${prefix}/fixture:${method}`);
        }
      }
      const bound = bindings.map((channel) => after.plugins.get(channel.provider_plugin_id!));
      expect(bound[0]?.id).toBe(newGemini);
      expect(bound[0]?.provider_config).toMatchObject({
        model_profiles: {
          "models/gemini-2.5-pro": {
            reasoning: {
              kind: "budget",
              minimum: 128,
              can_disable: false,
              budgets: { low: 1024, medium: 2048, high: 4096 },
            },
          },
        },
      });
      expect(bound[1]?.id).not.toBe(customGemini.id);
      expect(bound[1]?.provider_config).toMatchObject({
        model_profiles: {
          "gemini-4-carbon": { reasoning: { kind: "level", values: ["high"] } },
          "models/gemini-4-carbon": { reasoning: { kind: "level", values: ["low"] } },
          "custom-budget": { reasoning: { budgets: { low: 768, medium: 2048, high: 4096 } } },
        },
      });
      expect(bound[2]?.id).not.toBe(legacyUsage.id);
      expect(after.revokedPlugins.has(legacyUsage.id)).toBe(true);
      expect(await catalog.getProviderReplacement(legacyUsage.id)).toBe(bound[2]?.id);
      expect(bound[3]?.provider_config).toMatchObject({
        auth: { scheme: "azure_key", default_api_version: "2024-10-21" },
        async_task_config: { query_path: "/jobs/${task_id}" },
      });
      expect(bound[4]?.id).toBe(newMiniMax);
      expect(bound[4]?.provider_config).toMatchObject({ reasoning_field: "reasoning_content" });
      expect(
        await db`SELECT id, provider_plugin_id, status FROM public.async_tasks ORDER BY id`,
      ).toEqual([
        { id: "legacy-done", provider_plugin_id: legacyAzure.id, status: "SUCCEEDED" },
        { id: "legacy-queued", provider_plugin_id: bound[3]?.id, status: "QUEUED" },
      ]);
      expect(bound[2]?.provider_config).toMatchObject({
        endpoints: { responses: { protocol: "chat" } },
        usage_cache_partition: {
          hit_field: "prompt_cache_hit_tokens",
          miss_field: "prompt_cache_miss_tokens",
        },
      });
      expect((await catalog.getPlugin(customGemini.id))?.provider_config).toEqual(
        customGemini.provider_config,
      );
      const events =
        await db`SELECT payload FROM public.outbox_events WHERE kind = 'catalog.channel_bindings_changed' ORDER BY seq DESC LIMIT 1`;
      expect(events[0]?.payload.bindings).toEqual(
        expect.arrayContaining(
          bindings.map((channel, index) => ({
            id: channels[index]!.id,
            provider_plugin_id: channel.provider_plugin_id,
            config_revision: channels[index]!.config_revision + 1,
          })),
        ),
      );
    },
    (db) => migrateGatewayThrough(db, 2026113002),
  ));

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
      const ownerId = crypto.randomUUID();
      await db`
        INSERT INTO public.billing_accounts (id, name, currency, rpm, tpm, concurrency, enabled)
        VALUES (${ownerId}, 'historical-video', 'USD', 12, 100, 2, true)
      `;
      const owner = { id: ownerId };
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
        expect(
          await db`SELECT plugin_id, actor, reason FROM public.plugin_revocations WHERE plugin_id IN (${oldOpenai}, ${oldAnthropic})`,
        ).toEqual([{ plugin_id: oldAnthropic, actor: "operator", reason: "fixture revoke" }]);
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
        expect(after!.version).toBe(before!.version + 2);
        expect(after!.lineage_token).not.toBe(before!.lineage_token);
        await migrate(db);
        expect(await db`SELECT version::int, lineage_token FROM public.config_epoch`).toEqual([
          after,
        ]);
      },
      async () => {},
    ),
);

test.each([
  { occupied: [], suffix: "" },
  { occupied: [""], suffix: "+1" },
  { occupied: ["+2", "", "+1"], suffix: "+3" },
  { occupied: ["+4", "", "+1"], suffix: "+2" },
])(
  "symptom: occupied custom version labels prevent builtin Provider upgrade ($occupied)",
  ({ occupied, suffix }) =>
    withLedgerDb(
      async (db) => {
        const catalog = createCatalogRepository(db);
        const revisions = [];
        for (const label of occupied) {
          const existing = await catalog.upsertPlugin({
            name: "openai",
            version: "builtin:1.1.0" + label,
            capability: "PROVIDER",
            kind: "DECLARATIVE",
            provider_config: {
              base_dialect: "openai_chat",
              usage_dialect: "custom",
              auth: { scheme: "none" },
              endpoints: { chat: { path: "/private-chat" + label } },
            },
          });
          revisions.push({
            id: existing.id,
            version: existing.version,
            provider_config: existing.provider_config,
            builtin: false,
          });
        }
        await migrate(db);
        const rows =
          await db`SELECT id, version, provider_config, builtin FROM public.plugins WHERE name = 'openai' ORDER BY builtin, version`;
        expect(rows).toEqual([
          ...revisions.sort((left, right) => left.version.localeCompare(right.version)),
          {
            id: newOpenai,
            version: "builtin:1.1.0" + suffix,
            provider_config: getBuiltinProvider("openai")!.provider_config,
            builtin: true,
          },
        ]);
      },
      (db) => migrateGatewayThrough(db, 2026112902),
    ),
);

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

test("upgrading Gateway rebinds pinned DeepSeek channels and preserves historical task revisions", () =>
  withLedgerDb(
    async (db) => {
      const catalog = createCatalogRepository(db);
      const supplier = await catalog.upsertUpstreamAccount({ name: "deepseek-supplier" });
      const channel = await catalog.upsertChannel({
        name: "deepseek-pinned",
        kind: "deepseek",
        account_id: supplier.id,
        base_url: "https://provider.invalid",
        secret_ciphertext: "fixture",
        provider_plugin_id: oldDeepSeek,
        rpm: 20,
        concurrency: 2,
      });
      const ownerId = crypto.randomUUID();
      await db`INSERT INTO public.billing_accounts (id, name, currency, rpm, tpm, concurrency, enabled)
        VALUES (${ownerId}, 'deepseek-owner', 'USD', 10, 100, 2, true)`;
      await db`INSERT INTO public.async_tasks
        (id, request_id, billing_account_id, channel_id, provider_plugin_id, model, operation, upstream_task_id, status)
        VALUES
          ('deepseek-pending', gen_random_uuid(), ${ownerId}, ${channel.id}, ${oldDeepSeek}, 'fixture', 'videos', 'job-1', 'PROCESSING'),
          ('deepseek-history', gen_random_uuid(), ${ownerId}, ${channel.id}, ${oldDeepSeek}, 'fixture', 'videos', 'job-2', 'SUCCEEDED')`;
      const [epoch] = await db<{ version: number }[]>`SELECT version::int FROM public.config_epoch`;
      const [before] =
        await db`SELECT provider_plugin_id FROM public.channels WHERE id = ${channel.id}`;
      expect(before?.provider_plugin_id).toBe(oldDeepSeek);

      await migrate(db);
      await migrate(db);

      const snapshot = await catalog.loadSnapshot();
      expect(snapshot.epoch).toBe(epoch!.version + 2);
      expect(snapshot.channels.get(channel.id)).toMatchObject({
        provider_plugin_id: newDeepSeek,
        config_revision: channel.config_revision + 2,
      });
      expect(await catalog.getProviderReplacement(oldDeepSeek)).toBe(newDeepSeek);
      expect(snapshot.revokedPlugins.has(oldDeepSeek)).toBe(true);
      expect(await catalog.getPlugin(newDeepSeek)).toMatchObject({
        version: "builtin:1.3.0",
        provider_config: {
          backfill_missing_reasoning_on_tool_turns: true,
          model_profiles: {
            "deepseek-flash": {
              reasoning_by_protocol: { chat: { chat_disable_via: "thinking_disabled" } },
            },
          },
        },
      });
      expect(await db`SELECT id, provider_plugin_id FROM public.async_tasks ORDER BY id`).toEqual([
        { id: "deepseek-history", provider_plugin_id: oldDeepSeek },
        { id: "deepseek-pending", provider_plugin_id: newDeepSeek },
      ]);
    },
    (db) => migrateGatewayThrough(db, 2026120203),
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
        (gen_random_uuid(), ${accountId}, 'c-custom', 'openai', 'https://custom.invalid', ${independent}, 1, 0, 'PENDING', true),
        (gen_random_uuid(), ${accountId}, 'd-deepseek', 'deepseek', 'https://deepseek.invalid', ${oldDeepSeek}, 5, 5, 'SYNCED', true)`;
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
          {
            name: "d-deepseek",
            provider_plugin_id: newDeepSeek,
            desired_revision: 5,
            synced_revision: 5,
            sync_status: "SYNCED",
            enabled: true,
          },
        ]);
      } finally {
        await db.close();
      }
    },
    async () => {},
  ));
