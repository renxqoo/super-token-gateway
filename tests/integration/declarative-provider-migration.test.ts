import { expect, test } from "bun:test";
import {
  type DeclarativeProviderConfig,
  compileProviderBinding,
  prepareProviderPayload,
} from "@gateway/ai";
import { migrateConsoleDb } from "@gateway/console-api";
import { migrate } from "@gateway/ledger";
import {
  applyChannelBindings,
  readChannelBindings,
} from "../../apps/console-api/src/channel-bindings.ts";
import { withConsoleDb } from "./helpers/console-database.ts";
import { pluginRegistrationDigest } from "../../packages/ledger/src/catalog-epoch.ts";
import { withLedgerDb } from "./ledger-fixture.ts";

const DEEPSEEK_130 = "0a4114ac-742d-5a91-8d81-08c9907939dd";
const DEEPSEEK_140 = "ea8798cd-7213-5910-8548-50e37b498d60";
const DEEPSEEK_150 = "c95b898e-6927-5786-8e89-017582614b31";
const MINIMAX_110 = "b2bf40f9-597a-5ccd-802a-f18be75d82d8";
const MINIMAX_120 = "6506c7fb-b290-55f0-855c-0aca2f10f677";

test("migration 0076 and console 0041 upgrade builtins, custom plugins, configs, and channel bindings while preserving ACTIVE verification", () =>
  withLedgerDb(
    async (gwDb) => {
      const accountId = crypto.randomUUID();
      const billingAccountId = crypto.randomUUID();
      const priceId = crypto.randomUUID();
      const costId = crypto.randomUUID();
      const legacyReplacedOldId = crypto.randomUUID();
      const legacyReplacedNewId = crypto.randomUUID();
      const customMediaPluginId = crypto.randomUUID();
      const customBaseRespPluginId = crypto.randomUUID();
      const customDiagOnlyPluginId = crypto.randomUUID();
      const customMediaNoRulesPluginId = crypto.randomUUID();
      const deepseek130ChannelId = crypto.randomUUID();
      const deepseekChannelId = crypto.randomUUID();
      const minimaxChannelId = crypto.randomUUID();
      const customMediaChannelId = crypto.randomUUID();
      const adapterConfigOnlyChannelId = crypto.randomUUID();
      const legacyProbeChannelId = crypto.randomUUID();
      const routeId = crypto.randomUUID();
      const taskRequestId = crypto.randomUUID();

      const legacyMediaConfig = {
        base_dialect: "openai_chat",
        usage_dialect: "openai",
        auth: { scheme: "bearer" },
        media_dialect: "minimax",
        error_diagnostics: { request_id_header: "x-trace-id" },
        error_rules: [
          {
            when_http_status: [200],
            path: "base_resp.status_code",
            equals: 1002,
            retry_kind: "rate_limit",
          },
        ],
        endpoints: {
          chat: { path: "/v1/chat/completions" },
          speech: { path: "/v1/t2a_v2" },
        },
      };
      const legacyBaseRespOnlyConfig = {
        base_dialect: "openai_chat",
        usage_dialect: "openai",
        auth: { scheme: "bearer" },
        error_diagnostics: {
          code_path: "base_resp.status_code",
          request_id_header: "x-req-id",
        },
        error_rules: [
          {
            when_http_status: [200],
            path: "base_resp.status_code",
            equals: 1004,
            retry_kind: "auth_error",
          },
        ],
        endpoints: { chat: { path: "/v1/chat/completions" } },
      };

      const legacyDiagOnlyConfig = {
        base_dialect: "openai_chat",
        usage_dialect: "openai",
        auth: { scheme: "bearer" },
        error_diagnostics: { code_path: "base_resp.status_code" },
        endpoints: { chat: { path: "/v1/chat/completions" } },
      };
      const legacyMediaNoRulesConfig = {
        base_dialect: "openai_chat",
        usage_dialect: "openai",
        auth: { scheme: "bearer" },
        media_dialect: "minimax",
        endpoints: { chat: { path: "/v1/chat/completions" }, speech: { path: "/v1/t2a_v2" } },
      };

      await gwDb`
        INSERT INTO public.plugins (id, name, version, digest, capability, kind, provider_config, enabled, builtin)
        VALUES
          (${legacyReplacedOldId}::uuid, 'legacy-replaced', '1.0.0', ${"1".repeat(64)}, 'PROVIDER', 'DECLARATIVE', ${legacyMediaConfig}, false, false),
          (${legacyReplacedNewId}::uuid, 'legacy-replaced', '1.1.0', ${"2".repeat(64)}, 'PROVIDER', 'DECLARATIVE', '{"base_dialect":"openai_chat","usage_dialect":"openai","auth":{"scheme":"bearer"},"endpoints":{"chat":{"path":"/v1/chat/completions"}}}'::jsonb, true, false),
          (${customMediaPluginId}::uuid, 'custom-media', '1.0.0', ${"3".repeat(64)}, 'PROVIDER', 'DECLARATIVE', ${legacyMediaConfig}, true, false),
          (${customBaseRespPluginId}::uuid, 'custom-baseresp', '1.0.0', ${"4".repeat(64)}, 'PROVIDER', 'DECLARATIVE', ${legacyBaseRespOnlyConfig}, true, false),
          (${customDiagOnlyPluginId}::uuid, 'custom-diag-only', '1.0.0', ${"5".repeat(64)}, 'PROVIDER', 'DECLARATIVE', ${legacyDiagOnlyConfig}, true, false),
          (${customMediaNoRulesPluginId}::uuid, 'custom-media-norules', '1.0.0', ${"6".repeat(64)}, 'PROVIDER', 'DECLARATIVE', ${legacyMediaNoRulesConfig}, true, false)
      `;
      await gwDb`
        INSERT INTO public.provider_revision_replacements (old_id, new_id)
        VALUES (${legacyReplacedOldId}::uuid, ${legacyReplacedNewId}::uuid)
      `;
      await gwDb`
        INSERT INTO public.plugin_revocations (plugin_id, actor, reason, config_epoch)
        VALUES (${DEEPSEEK_130}::uuid, 'security-audit', 'Retired old revision', 1)
        ON CONFLICT (plugin_id) DO NOTHING
      `;

      await gwDb`
        INSERT INTO public.upstream_accounts (id, name, state)
        VALUES (${accountId}::uuid, 'mig-upstream', 'ACTIVE')
      `;
      await gwDb`
        INSERT INTO public.billing_accounts (id, name, currency, rpm, tpm, concurrency)
        VALUES (${billingAccountId}::uuid, 'mig-customer', 'USD', 100, 100000, 10)
      `;
      await gwDb`
        INSERT INTO public.models (name, operations, max_output_tokens)
        VALUES ('mig-model', ARRAY['chat', 'speech', 'videos'], 4096)
      `;
      await gwDb`
        INSERT INTO public.price_versions (id, side, currency, rates, source_digest)
        VALUES
          (${priceId}::uuid, 'CUSTOMER', 'USD', '{}'::jsonb, ${"a".repeat(64)}),
          (${costId}::uuid, 'SUPPLIER', 'USD', '{}'::jsonb, ${"b".repeat(64)})
      `;
      await gwDb`
        INSERT INTO public.channels (
          id, account_id, name, adapter_version_id, base_url, secret_ciphertext,
          rpm, concurrency, state, connection_revision, verified_connection_revision,
          adapter_config, config_revision
        )
        VALUES
          (${deepseek130ChannelId}::uuid, ${accountId}::uuid, 'ds-130-active', ${DEEPSEEK_130}::uuid, 'https://api.deepseek.example', 'enc', 100, 10, 'ACTIVE', 1, 1, '{}'::jsonb, 1),
          (${deepseekChannelId}::uuid, ${accountId}::uuid, 'ds-active', ${DEEPSEEK_140}::uuid, 'https://api.deepseek.example', 'enc', 100, 10, 'ACTIVE', 1, 1, '{}'::jsonb, 1),
          (${minimaxChannelId}::uuid, ${accountId}::uuid, 'mm-active', ${MINIMAX_110}::uuid, 'https://api.minimax.example', 'enc', 100, 10, 'ACTIVE', 1, 1, '{}'::jsonb, 1),
          (${customMediaChannelId}::uuid, ${accountId}::uuid, 'custom-active', ${customMediaPluginId}::uuid, 'https://api.custom.example', 'enc', 100, 10, 'ACTIVE', 1, 1, '{"media_dialect":"minimax"}'::jsonb, 1),
          (${adapterConfigOnlyChannelId}::uuid, ${accountId}::uuid, 'cfg-only-active', ${legacyReplacedNewId}::uuid, 'https://api.cfg.example', 'enc', 100, 10, 'ACTIVE', 1, 1, '{"media_dialect":"minimax"}'::jsonb, 1),
          (${legacyProbeChannelId}::uuid, ${accountId}::uuid, 'legacy-ds-anthropic', ${legacyReplacedNewId}::uuid, 'https://API.DEEPSEEK.COM:443/anthropic///', 'enc', 100, 10, 'ACTIVE', 1, 1, '{}'::jsonb, 1)
      `;
      await gwDb`
        INSERT INTO public.routes (
          id, model_name, channel_id, upstream_model, billing_price_id, cost_version_id, adapter_overrides
        )
        VALUES (
          ${routeId}::uuid,
          'mig-model',
          ${customMediaChannelId}::uuid,
          'speech-2.8-hd',
          ${priceId}::uuid,
          ${costId}::uuid,
          '{"media_dialect":"minimax","error_rules":[{"path":"base_resp.status_code","equals":1002,"retry_kind":"rate_limit"}]}'::jsonb
        )
      `;
      await gwDb`
        INSERT INTO public.async_tasks (
          id, request_id, billing_account_id, channel_id, model, operation,
          upstream_task_id, status, provider_plugin_id, upstream_adapter_config
        )
        VALUES (
          'task-mig-1',
          ${taskRequestId}::uuid,
          ${billingAccountId}::uuid,
          ${customMediaChannelId}::uuid,
          'mig-model',
          'videos',
          'up-task-1',
          'QUEUED',
          ${customMediaPluginId}::uuid,
          '{"media_dialect":"minimax"}'::jsonb
        )
      `;

      await migrate(gwDb);

      const [ds150] = await gwDb`
        SELECT id::text, enabled, provider_config FROM public.plugins WHERE id = ${DEEPSEEK_150}::uuid
      `;
      expect(ds150?.enabled).toBe(true);
      expect(ds150?.provider_config?.messages_compat).toEqual({
        envelope_field: "dsh_plugin_packages",
        effort_values: ["low", "high", "max"],
        prefix_reasoning_history: true,
      });
      const ds150Revoked = await gwDb`
        SELECT plugin_id FROM public.plugin_revocations WHERE plugin_id = ${DEEPSEEK_150}::uuid
      `;
      expect(ds150Revoked).toEqual([]);

      const [mm120] = await gwDb`
        SELECT id::text, enabled, provider_config FROM public.plugins WHERE id = ${MINIMAX_120}::uuid
      `;
      expect(mm120?.enabled).toBe(true);
      expect(mm120?.provider_config?.error_diagnostics).toEqual({
        code_path: "base_resp.status_code",
        ok_values: [0, "0"],
      });

      const oldAlreadyReplaced = await gwDb`
        SELECT new_id::text FROM public.provider_revision_replacements WHERE old_id = ${legacyReplacedOldId}::uuid
      `;
      expect(oldAlreadyReplaced).toEqual([{ new_id: legacyReplacedNewId }]);

      const [customReplacement] = await gwDb`
        SELECT p.id::text, p.name, p.version, p.capability, p.kind, p.digest,
          p.webhook_config, p.provider_config, p.manifest
        FROM public.provider_revision_replacements r
        JOIN public.plugins p ON p.id = r.new_id
        WHERE r.old_id = ${customMediaPluginId}::uuid
      `;
      expect(customReplacement).toBeDefined();
      expect(customReplacement.digest).toBe(pluginRegistrationDigest(customReplacement));
      expect(customReplacement.provider_config.media_dialect).toBeUndefined();
      expect(customReplacement.provider_config.binary_response).toMatchObject({
        operation: "speech",
        when_request_strings: ["input"],
        when_request_absent: ["text"],
        encoding: "hex",
      });
      expect(customReplacement.provider_config.request_rules).toHaveLength(7);
      expect(customReplacement.provider_config.request_rules[0].match).toEqual({
        operation: "speech",
        string_fields: ["input"],
        absent: ["text", "voice_setting"],
      });
      expect(customReplacement.provider_config.error_diagnostics).toEqual({
        code_path: "base_resp.status_code",
        ok_values: [0, "0"],
        request_id_header: "x-trace-id",
      });

      const [baseRespReplacement] = await gwDb`
        SELECT p.provider_config
        FROM public.provider_revision_replacements r
        JOIN public.plugins p ON p.id = r.new_id
        WHERE r.old_id = ${customBaseRespPluginId}::uuid
      `;
      expect(baseRespReplacement?.provider_config?.error_diagnostics).toEqual({
        code_path: "base_resp.status_code",
        ok_values: [0, "0"],
        request_id_header: "x-req-id",
      });

      const [diagOnlyReplacement] = await gwDb`
        SELECT p.provider_config
        FROM public.provider_revision_replacements r
        JOIN public.plugins p ON p.id = r.new_id
        WHERE r.old_id = ${customDiagOnlyPluginId}::uuid
      `;
      expect(diagOnlyReplacement?.provider_config?.error_diagnostics).toEqual({
        code_path: "base_resp.status_code",
        ok_values: [0, "0"],
      });

      const [mediaNoRulesReplacement] = await gwDb`
        SELECT p.provider_config
        FROM public.provider_revision_replacements r
        JOIN public.plugins p ON p.id = r.new_id
        WHERE r.old_id = ${customMediaNoRulesPluginId}::uuid
      `;
      expect(mediaNoRulesReplacement?.provider_config?.error_diagnostics).toEqual({
        code_path: "base_resp.status_code",
        ok_values: [0, "0"],
      });

      const migratedResolved = {
        source: "db_pinned" as const,
        plugin_id: customReplacement.id as string,
        name: "custom-media",
        version: "migrated",
        kind: "DECLARATIVE" as const,
        config: customReplacement.provider_config as DeclarativeProviderConfig,
      };
      const migratedBinding = compileProviderBinding(migratedResolved, {
        baseUrl: "https://api.custom.example",
        upstreamModel: "video-1",
        channelAdapterConfig: undefined,
        routeAdapterOverrides: undefined,
        requestPolicy: undefined,
      });
      expect(
        prepareProviderPayload({
          resolved: migratedResolved,
          merged: migratedBinding.overrides,
          operation: "videos",
          upstreamProtocol: null,
          upstreamModel: "video-1",
          clientBody: { model: "video-1", prompt: "sunset" },
          isStream: false,
        }).payload.ratio,
      ).toBe("16:9");
      expect(
        prepareProviderPayload({
          resolved: migratedResolved,
          merged: migratedBinding.overrides,
          operation: "videos",
          upstreamProtocol: null,
          upstreamModel: "video-1",
          clientBody: { model: "video-1" },
          isStream: false,
        }).payload.ratio,
      ).toBe("16:9");
      expect(
        prepareProviderPayload({
          resolved: migratedResolved,
          merged: migratedBinding.overrides,
          operation: "videos",
          upstreamProtocol: null,
          upstreamModel: "video-1",
          clientBody: {
            model: "video-1",
            prompt: "animate",
            input_reference: "https://img.example/frame.png",
          },
          isStream: false,
        }).payload.ratio,
      ).toBeUndefined();

      type ChannelRow = {
        id: string;
        adapter_version_id: string;
        state: string;
        connection_revision: number;
        verified_connection_revision: number | null;
        config_revision: number;
        adapter_config: {
          media_dialect?: string;
          binary_response?: { operation?: string };
          model_list_probe?: { path: string; origin_relative?: boolean; auth?: { scheme: string } };
        };
      };
      const gwChannels = (await gwDb`
        SELECT id::text, adapter_version_id::text, state, connection_revision::int,
          verified_connection_revision::int, config_revision::int, adapter_config
        FROM public.channels
        ORDER BY name
      `) as ChannelRow[];
      const byId = new Map(gwChannels.map((row) => [row.id, row]));
      expect(byId.get(deepseek130ChannelId)).toMatchObject({
        adapter_version_id: DEEPSEEK_150,
        state: "ACTIVE",
        connection_revision: 1,
        verified_connection_revision: 1,
        config_revision: 2,
      });
      expect(byId.get(deepseekChannelId)).toMatchObject({
        adapter_version_id: DEEPSEEK_150,
        state: "ACTIVE",
        connection_revision: 1,
        verified_connection_revision: 1,
        config_revision: 2,
      });
      expect(byId.get(minimaxChannelId)).toMatchObject({
        adapter_version_id: MINIMAX_120,
        state: "ACTIVE",
        connection_revision: 1,
        verified_connection_revision: 1,
        config_revision: 2,
      });
      expect(byId.get(customMediaChannelId)).toMatchObject({
        adapter_version_id: customReplacement.id,
        state: "ACTIVE",
        connection_revision: 1,
        verified_connection_revision: 1,
        config_revision: 3,
      });
      expect(byId.get(customMediaChannelId)?.adapter_config?.media_dialect).toBeUndefined();
      expect(byId.get(customMediaChannelId)?.adapter_config?.binary_response?.operation).toBe(
        "speech",
      );
      expect(byId.get(adapterConfigOnlyChannelId)).toMatchObject({
        adapter_version_id: legacyReplacedNewId,
        state: "ACTIVE",
        connection_revision: 1,
        verified_connection_revision: 1,
        config_revision: 2,
      });
      expect(byId.get(adapterConfigOnlyChannelId)?.adapter_config?.media_dialect).toBeUndefined();
      expect(byId.get(legacyProbeChannelId)).toMatchObject({
        state: "ACTIVE",
        verified_connection_revision: 1,
        config_revision: 2,
        adapter_config: {
          model_list_probe: {
            path: "/models",
            origin_relative: true,
            auth: { scheme: "bearer" },
          },
        },
      });

      const [migratedRoute] = await gwDb`
        SELECT adapter_overrides FROM public.routes WHERE id = ${routeId}::uuid
      `;
      expect(migratedRoute.adapter_overrides.media_dialect).toBeUndefined();
      expect(migratedRoute.adapter_overrides.binary_response.operation).toBe("speech");
      expect(migratedRoute.adapter_overrides.error_diagnostics).toEqual({
        code_path: "base_resp.status_code",
        ok_values: [0, "0"],
      });

      const [migratedTask] = await gwDb`
        SELECT provider_plugin_id::text, upstream_adapter_config
        FROM public.async_tasks WHERE id = 'task-mig-1'
      `;
      expect(migratedTask.provider_plugin_id).toBe(customReplacement.id);
      expect(migratedTask.upstream_adapter_config.media_dialect).toBeUndefined();
      expect(migratedTask.upstream_adapter_config.binary_response.operation).toBe("speech");

      const outboxEvents = (await gwDb`
        SELECT payload FROM public.outbox_events WHERE kind = 'catalog.channel_bindings_changed'
      `) as { payload: { bindings: unknown } }[];
      expect(outboxEvents.length).toBeGreaterThan(0);
      const emittedBindings = outboxEvents.flatMap((row) =>
        readChannelBindings(row.payload.bindings),
      );
      expect(emittedBindings.length).toBe(4);
      expect(emittedBindings.every((binding) => binding.preserve_verification === true)).toBe(true);

      await withConsoleDb(async (conDb) => {
        await conDb`
          INSERT INTO public.upstream_accounts (id, name, state, sync_status)
          VALUES (${accountId}::uuid, 'mig-upstream', 'ACTIVE', 'SYNCED')
        `;
        await conDb`
          INSERT INTO public.model_catalog (name, display_name, operations, sync_status)
          VALUES ('mig-model', 'Mig Model', ARRAY['chat', 'speech', 'videos'], 'SYNCED')
        `;
        await conDb`
          INSERT INTO public.channels (
            id, account_id, name, adapter_version_id, base_url, state,
            connection_revision, verified_connection_revision, provider_binding_revision,
            adapter_config, sync_status
          )
          VALUES
            (${deepseekChannelId}::uuid, ${accountId}::uuid, 'ds-active', ${DEEPSEEK_140}::uuid, 'https://api.deepseek.example', 'ACTIVE', 1, 1, 1, '{}'::jsonb, 'SYNCED'),
            (${minimaxChannelId}::uuid, ${accountId}::uuid, 'mm-active', ${MINIMAX_110}::uuid, 'https://api.minimax.example', 'ACTIVE', 1, 1, 1, '{}'::jsonb, 'SYNCED'),
            (${customMediaChannelId}::uuid, ${accountId}::uuid, 'custom-active', ${customMediaPluginId}::uuid, 'https://api.custom.example', 'ACTIVE', 1, 1, 1, '{"media_dialect":"minimax"}'::jsonb, 'SYNCED'),
            (${legacyProbeChannelId}::uuid, ${accountId}::uuid, 'legacy-ds-anthropic', ${legacyReplacedNewId}::uuid, 'https://api.deepseek.com/anthropic/', 'ACTIVE', 1, 1, 1, '{}'::jsonb, 'SYNCED')
        `;
        await conDb`
          INSERT INTO public.routes (
            id, model_name, channel_id, upstream_model, billing_price_id, cost_version_id,
            adapter_overrides, sync_status
          )
          VALUES (
            ${routeId}::uuid,
            'mig-model',
            ${customMediaChannelId}::uuid,
            'speech-2.8-hd',
            ${priceId}::uuid,
            ${costId}::uuid,
            '{"media_dialect":"minimax","error_rules":[{"path":"base_resp.status_code","equals":1002,"retry_kind":"rate_limit"}]}'::jsonb,
            'SYNCED'
          )
        `;

        await migrateConsoleDb(conDb);

        const [conRoute] = await conDb`
          SELECT adapter_overrides FROM public.routes WHERE id = ${routeId}::uuid
        `;
        expect(conRoute.adapter_overrides.media_dialect).toBeUndefined();
        expect(conRoute.adapter_overrides.binary_response.operation).toBe("speech");
        expect(conRoute.adapter_overrides.error_diagnostics).toEqual({
          code_path: "base_resp.status_code",
          ok_values: [0, "0"],
        });

        await applyChannelBindings(conDb, emittedBindings);

        type ConsoleChannelRow = {
          id: string;
          adapter_version_id: string;
          state: string;
          verified_connection_revision: number | null;
          provider_binding_revision: number;
          adapter_config: {
            media_dialect?: string;
            model_list_probe?: {
              path: string;
              origin_relative?: boolean;
              auth?: { scheme: string };
            };
          };
        };
        const conChannels = (await conDb`
          SELECT id::text, adapter_version_id::text, state, verified_connection_revision::int,
            provider_binding_revision::int, adapter_config
          FROM public.channels
        `) as ConsoleChannelRow[];
        const conById = new Map(conChannels.map((row) => [row.id, row]));
        expect(conById.get(deepseekChannelId)).toMatchObject({
          adapter_version_id: DEEPSEEK_150,
          state: "ACTIVE",
          verified_connection_revision: 1,
          provider_binding_revision: 2,
        });
        expect(conById.get(minimaxChannelId)).toMatchObject({
          adapter_version_id: MINIMAX_120,
          state: "ACTIVE",
          verified_connection_revision: 1,
          provider_binding_revision: 2,
        });
        expect(conById.get(customMediaChannelId)).toMatchObject({
          adapter_version_id: customReplacement.id,
          state: "ACTIVE",
          verified_connection_revision: 1,
          provider_binding_revision: 3,
        });
        expect(conById.get(customMediaChannelId)?.adapter_config?.media_dialect).toBeUndefined();
        expect(conById.get(legacyProbeChannelId)?.adapter_config?.model_list_probe).toEqual({
          path: "/models",
          origin_relative: true,
          auth: { scheme: "bearer" },
        });

        const unrelatedAdapterId = crypto.randomUUID();
        const migratedAfterSwapId = crypto.randomUUID();
        await applyChannelBindings(conDb, [
          {
            id: customMediaChannelId,
            adapter_version_id: unrelatedAdapterId,
            config_revision: 4,
          },
          {
            id: customMediaChannelId,
            adapter_version_id: migratedAfterSwapId,
            config_revision: 5,
            preserve_verification: true,
          },
        ]);
        const [pausedChannel] = await conDb`
          SELECT adapter_version_id::text, state, verified_connection_revision,
            provider_binding_revision::int
          FROM public.channels WHERE id = ${customMediaChannelId}::uuid
        `;
        expect(pausedChannel).toEqual({
          adapter_version_id: migratedAfterSwapId,
          state: "PAUSED",
          verified_connection_revision: null,
          provider_binding_revision: 5,
        });
      }, 2026121012);
    },
    (db) => migrate(db, 2026121305),
  ));
