import { expect, test } from "bun:test";
import { migrate } from "@gateway/ledger";
import { builtinProviderRevisionId, getBuiltinProvider } from "@gateway/plugin-engine";
import { pluginRegistrationDigest } from "../../packages/ledger/src/catalog-epoch.ts";
import { withLedgerDb } from "./ledger-fixture.ts";

test("symptom: upgrading to model profiles loses the image cap on an existing custom official channel", () =>
  withLedgerDb(
    async (db) => {
      const accountId = crypto.randomUUID();
      const pluginId = crypto.randomUUID();
      const customer = crypto.randomUUID();
      const supplier = crypto.randomUUID();
      const previous = "c95b898e-6927-5786-8e89-017582614b31";
      const custom = {
        base_dialect: "openai_chat",
        usage_dialect: "openai",
        auth: { scheme: "bearer" },
        endpoints: { chat: { path: "/chat/completions" } },
        model_profiles: {
          "deepseek-flash": { reasoning: { kind: "unsupported" } },
          other: { reasoning: { kind: "unsupported" } },
        },
      } as const;
      await db`INSERT INTO public.plugins (id,name,version,digest,capability,kind,provider_config,enabled,builtin)
      VALUES (${pluginId},'pinned-example','1',${"a".repeat(64)},'PROVIDER','DECLARATIVE',${custom}::jsonb,true,false)`;
      await db`INSERT INTO public.upstream_accounts (id,name,state) VALUES (${accountId},'example','ACTIVE')`;
      await db`INSERT INTO public.models (name,operations,max_output_tokens) VALUES ('example',ARRAY['chat'],4096)`;
      await db`INSERT INTO public.price_versions (id,side,currency,rates,source_digest) VALUES
      (${customer},'CUSTOMER','USD','{}',${"b".repeat(64)}),(${supplier},'SUPPLIER','USD','{}',${"c".repeat(64)})`;
      const official = "https://api.deepseek.com";
      const ids = new Map<string, string>();
      for (const [name, revision, url, model] of [
        ["custom", pluginId, official, "deepseek-flash"],
        ["builtin", previous, official + "/v1", "deepseek-flash"],
        ["override", pluginId, official, "deepseek-flash"],
        ["proxy", pluginId, official + ".example.test", "deepseek-flash"],
        ["unrelated", pluginId, official, "other"],
      ] as const) {
        const id = crypto.randomUUID();
        ids.set(name, id);
        await db`INSERT INTO public.channels(id,account_id,name,adapter_version_id,base_url,secret_ciphertext,rpm,concurrency,state,connection_revision,verified_connection_revision,config_revision)
        VALUES(${id},${accountId},${name},${revision},${url},'enc',100,10,'ACTIVE',2,2,5)`;
        await db`INSERT INTO public.routes(id,model_name,channel_id,upstream_model,billing_price_id,cost_version_id,adapter_overrides)
        VALUES(gen_random_uuid(),'example',${id},${model},${customer},${supplier},'{"text_input_controls":{"custom":"boolean"}}')`;
      }
      await db`UPDATE public.routes SET adapter_overrides='{"path_override":"/private/chat"}' WHERE channel_id=${ids.get("override")!}`;
      await migrate(db);
      await migrate(db);
      const preset = getBuiltinProvider("deepseek")!;
      type Row = Parameters<typeof pluginRegistrationDigest>[0] & {
        channel: string;
        id: string;
        digest: string;
      };
      const rows = await db<
        Row[]
      >`SELECT c.name as channel,c.state,c.connection_revision::int,c.verified_connection_revision::int,c.config_revision::int,
      r.adapter_overrides,p.id,p.name,p.version,p.digest,p.capability,p.kind,p.provider_config,p.webhook_config,p.manifest
      FROM public.channels c JOIN public.plugins p ON p.id=c.adapter_version_id JOIN public.routes r ON r.channel_id=c.id WHERE c.account_id=${accountId}`;
      function channel(name: string) {
        const row = rows.find((item) => item.channel === name);
        if (!row) throw new Error("Missing channel " + name);
        return row;
      }
      const upgraded = channel("custom");
      const builtin = channel("builtin");
      expect(upgraded.id).not.toBe(pluginId);
      expect(upgraded.digest).toBe(pluginRegistrationDigest(upgraded));
      expect(upgraded.provider_config).toEqual({
        ...custom,
        model_profiles: {
          ...custom.model_profiles,
          "deepseek-flash": {
            reasoning: { kind: "unsupported" },
            input_image_tokens: {
              chat: {
                max_tokens_per_image: 1024,
                endpoints: [official + "/chat/completions", official + "/v1/chat/completions"],
              },
            },
          },
        },
      });
      expect(builtin.id).toBe(builtinProviderRevisionId(preset.digest));
      expect(builtin.provider_config).toEqual(preset.provider_config);
      for (const name of ["custom", "builtin"])
        expect(channel(name)).toMatchObject({
          state: "ACTIVE",
          connection_revision: 2,
          verified_connection_revision: 2,
          config_revision: 6,
          adapter_overrides: { text_input_controls: { custom: "boolean" } },
        });
      for (const name of ["proxy", "unrelated", "override"])
        expect(channel(name)).toMatchObject({
          id: pluginId,
          config_revision: 5,
          provider_config: custom,
        });
      const events = await db<
        {
          payload: {
            bindings: {
              id: string;
              adapter_version_id: string;
              config_revision: number;
              preserve_verification: boolean;
            }[];
          };
        }[]
      >`SELECT payload FROM public.outbox_events WHERE kind='catalog.channel_bindings_changed'`;
      const bindings = events
        .flatMap((e) => e.payload.bindings)
        .filter((b) => Array.from(ids.values()).includes(b.id));
      expect(bindings).toHaveLength(2);
      for (const name of ["custom", "builtin"])
        expect(bindings).toContainEqual({
          id: ids.get(name)!,
          adapter_version_id: channel(name).id,
          config_revision: 6,
          preserve_verification: true,
        });
    },
    (db) => migrate(db, 2026121406),
  ));

test("symptom: native Responses and Messages channels still reserve the full price ceiling for Flash images", () =>
  withLedgerDb(
    async (db) => {
      const account = crypto.randomUUID();
      const customer = crypto.randomUUID();
      const supplier = crypto.randomUUID();
      await db`INSERT INTO public.upstream_accounts(id,name,state) VALUES (${account},'native','ACTIVE')`;
      await db`INSERT INTO public.models(name,operations,max_output_tokens) VALUES ('native',ARRAY['responses','messages'],4096)`;
      await db`INSERT INTO public.price_versions (id,side,currency,rates,source_digest) VALUES
        (${customer},'CUSTOMER','USD','{}',${"b".repeat(64)}),(${supplier},'SUPPLIER','USD','{}',${"c".repeat(64)})`;
      const url = "https://api.deepseek.com";
      const variants = [
        ["messages", "anthropic", url + "/anthropic", "/anthropic/v1/messages"],
        ["responses", "openai", url, "/responses"],
      ] as const;
      for (const [protocol, preset, origin] of [
        ...variants,
        ["responses", "deepseek", url] as const,
      ]) {
        const id = builtinProviderRevisionId(getBuiltinProvider(preset)!.digest);
        for (const [suffix, base] of [
          ["direct", origin],
          ["proxy", "https://proxy.example.com"],
        ] as const) {
          const channel = crypto.randomUUID();
          await db`INSERT INTO public.channels(id,account_id,name,adapter_version_id,base_url,secret_ciphertext,rpm,concurrency,state,connection_revision,verified_connection_revision,config_revision)
          VALUES(${channel},${account},${preset === "deepseek" ? "converted-" + suffix : protocol + "-" + suffix},${id},${base},'enc',100,10,'ACTIVE',1,1,1)`;
          await db`INSERT INTO public.routes(id,model_name,channel_id,upstream_model,billing_price_id,cost_version_id,operation_allowlist)
          VALUES(gen_random_uuid(),'native',${channel},'deepseek-flash',${customer},${supplier},${[protocol]}::text[])`;
        }
      }
      await migrate(db);
      const rows = await db<
        {
          name: string;
          state: string;
          id: string;
          provider_config: Record<string, unknown>;
          bounds: Record<string, { max_tokens_per_image: number; endpoints: string[] }> | null;
        }[]
      >`
        SELECT c.name,c.state,p.id,p.provider_config,p.provider_config #> '{model_profiles,deepseek-flash,input_image_tokens}' AS bounds
        FROM public.channels c JOIN public.plugins p ON p.id=c.adapter_version_id WHERE c.account_id=${account}
      `;
      expect(rows.find((row) => row.name === "converted-direct")?.id).toBe(
        builtinProviderRevisionId(getBuiltinProvider("deepseek")!.digest),
      );
      for (const [protocol, preset, , path] of variants) {
        const original = getBuiltinProvider(preset)!;
        const upgraded = rows.find((row) => row.name === protocol + "-direct");
        expect(upgraded?.bounds?.[protocol]?.max_tokens_per_image, protocol).toBe(1024);
        expect(upgraded?.bounds?.[protocol]?.endpoints).toContain(url + path);
        expect(upgraded?.state).toBe("ACTIVE");
        expect(upgraded?.provider_config).toMatchObject(original.provider_config);
        expect(rows.find((row) => row.name === protocol + "-proxy")).toMatchObject({
          id: builtinProviderRevisionId(original.digest),
          bounds: null,
        });
      }
    },
    (db) => migrate(db, 2026121407),
  ));

test.each(["chat", "responses", "messages", "chat after 0082"] as const)(
  "symptom: Flash %s migration misses the effective endpoint or overwrites another protocol's explicit bound",
  (variant) =>
    withLedgerDb(
      async (db) => {
        const account = crypto.randomUUID();
        const channel = crypto.randomUUID();
        const id = crypto.randomUUID();
        const customer = crypto.randomUUID();
        const supplier = crypto.randomUUID();
        const protocol = variant === "chat after 0082" ? "chat" : variant;
        const native = protocol === "messages";
        const entry = native ? "messages" : "chat";
        const preserved = protocol === "chat" ? "responses" : "chat";
        const custom = {
          base_dialect: native
            ? "anthropic_messages"
            : protocol === "responses"
              ? "openai_responses"
              : "openai_chat",
          usage_dialect: native ? "anthropic" : "openai",
          auth: { scheme: "bearer" },
          endpoints: {
            default: {
              path: native
                ? "/anthropic/v1/messages"
                : protocol === "chat"
                  ? "/chat/completions"
                  : "/v1/responses",
            },
          },
          model_profiles: {
            "deepseek-flash": {
              input_image_tokens: { [preserved]: { max_tokens_per_image: 3968 } },
            },
          },
        };
        await db`INSERT INTO public.plugins (id,name,version,digest,capability,kind,provider_config,enabled,builtin)
      VALUES (${id},'pinned-example','1',${"a".repeat(64)},'PROVIDER','DECLARATIVE',${custom}::jsonb,true,false)`;
        await db`INSERT INTO public.upstream_accounts(id,name,state) VALUES (${account},'native','ACTIVE')`;
        await db`INSERT INTO public.models(name,operations,max_output_tokens) VALUES ('native',${[entry]}::text[],4096)`;
        await db`INSERT INTO public.price_versions (id,side,currency,rates,source_digest) VALUES
      (${customer},'CUSTOMER','USD','{}',${"b".repeat(64)}),(${supplier},'SUPPLIER','USD','{}',${"c".repeat(64)})`;
        await db`INSERT INTO public.channels(id,account_id,name,adapter_version_id,base_url,secret_ciphertext,rpm,concurrency,state,connection_revision,verified_connection_revision,config_revision)
      VALUES(${channel},${account},'custom',${id},'https://api.deepseek.com','enc',100,10,'ACTIVE',1,1,1)`;
        await db`INSERT INTO public.routes(id,model_name,channel_id,upstream_model,billing_price_id,cost_version_id,operation_allowlist)
      VALUES(gen_random_uuid(),'native',${channel},'deepseek-flash',${customer},${supplier},${[entry]}::text[])`;
        if (variant === "chat after 0082") await migrate(db, 2026121408);
        await migrate(db);
        const [result] =
          await db`SELECT p.provider_config #> '{model_profiles,deepseek-flash,input_image_tokens}' AS bounds
      FROM public.channels c JOIN public.plugins p ON p.id=c.adapter_version_id WHERE c.id=${channel}`;
        expect(result?.bounds).toMatchObject({
          [preserved]: { max_tokens_per_image: 3968 },
          [protocol]: { max_tokens_per_image: 1024 },
        });
      },
      (db) => migrate(db, variant.startsWith("chat") ? 2026121406 : 2026121408),
    ),
);
