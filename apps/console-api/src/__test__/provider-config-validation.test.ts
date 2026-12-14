import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { GatewayError } from "@gateway/contracts";
import { createRouteSchema, updateRouteSchema } from "../routes/admin-route-input.ts";
import { registerAdminUpstreamRoutes } from "../routes/admin-upstream.ts";
import { createAdminOpsRoutes } from "../routes/admin-ops.ts";
import type { ConsoleDeps, ConsoleEnv } from "../routes/shared.ts";

const accountId = "00000000-0000-4000-8000-000000000001";
const adapterVersionId = "00000000-0000-4000-8000-000000000002";
const channelId = "00000000-0000-4000-8000-000000000003";
const tokenizerId = "00000000-0000-4000-8000-000000000004";

function createValidationApp(overrides?: {
  onCreateChannel?: () => void;
  onUpdateChannel?: () => void;
  onPreviewProvider?: (body: Record<string, unknown>) => Record<string, unknown>;
}) {
  const app = new Hono<ConsoleEnv>();
  app.onError((err, c) => {
    if (err instanceof GatewayError) {
      return c.json({ error: { code: err.code, message: err.message } }, err.status as 400);
    }
    return c.json({ error: { code: "internal_error", message: String(err) } }, 500);
  });
  app.use("*", async (c, next) => {
    c.set("user", {
      id: "00000000-0000-4000-8000-000000000099",
      email: "admin@example.test",
      displayName: "Admin",
      isPlatformAdmin: true,
      status: "ACTIVE",
      sessionId: "00000000-0000-4000-8000-000000000098",
      sessionScope: "ADMIN",
    });
    await next();
  });

  const deps = {
    orm: {
      insert: () => ({
        values: async () => {
          overrides?.onCreateChannel?.();
        },
      }),
    },
    sync: {
      catalog: {
        syncChannel: async (id: string) => ({ id, state: "DRAFT" }),
        updateChannel: async (id: string) => {
          overrides?.onUpdateChannel?.();
          return { id, state: "DRAFT" };
        },
      },
    },
    gateway: {
      previewProvider: async (body: Record<string, unknown>) =>
        overrides?.onPreviewProvider ? overrides.onPreviewProvider(body) : { ok: true, body },
    },
  } as unknown as ConsoleDeps;

  registerAdminUpstreamRoutes({ app, deps });
  app.route("/", createAdminOpsRoutes(deps));
  return app;
}

function postJson(app: Hono<ConsoleEnv>, method: string, path: string, body: unknown) {
  return app.request(path, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("Console API shared provider config validation", () => {
  test("POST and PATCH /channels reject balance_query with guidance and reject invalid adapter_config before touching persistence", async () => {
    let touchedDb = false;
    let touchedSync = false;
    const app = createValidationApp({
      onCreateChannel: () => {
        touchedDb = true;
      },
      onUpdateChannel: () => {
        touchedSync = true;
      },
    });

    const baseCreate = {
      account_id: accountId,
      name: "Primary Upstream",
      adapter_version_id: adapterVersionId,
      base_url: "https://api.example.test/v1",
      api_key: "secret-key",
    };

    const balanceRes = await postJson(app, "POST", "/channels", {
      ...baseCreate,
      adapter_config: { balance_query: { path: "/balance" } },
    });
    expect(balanceRes.status).toBe(400);
    expect(await balanceRes.json()).toEqual({
      error: {
        code: "validation_error",
        message:
          "adapter_config.balance_query: Configure balance queries in the account accounting connections",
      },
    });

    const legacyRes = await postJson(app, "POST", "/channels", {
      ...baseCreate,
      adapter_config: { media_dialect: "legacy" },
    });
    expect(legacyRes.status).toBe(400);
    expect((await legacyRes.json()) as { error: { code: string } }).toMatchObject({
      error: { code: "validation_error" },
    });

    const protoRes = await app.request("/channels", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(baseCreate).replace(
        /\}$/,
        ',"adapter_config":{"__proto__":{"polluted":true}}}',
      ),
    });
    expect(protoRes.status).toBe(400);
    expect((await protoRes.json()) as { error: { code: string } }).toMatchObject({
      error: { code: "validation_error" },
    });

    const unsafeProbeRes = await postJson(app, "PATCH", `/channels/${channelId}`, {
      adapter_config: { model_list_probe: { path: "/\t/evil.test/models" } },
    });
    expect(unsafeProbeRes.status).toBe(400);
    expect((await unsafeProbeRes.json()) as { error: { code: string } }).toMatchObject({
      error: { code: "validation_error" },
    });

    expect(touchedDb).toBe(false);
    expect(touchedSync).toBe(false);

    const validPatch = await postJson(app, "PATCH", `/channels/${channelId}`, {
      adapter_config: {
        model_list_probe: {
          path: "/models",
          origin_relative: true,
          auth: { scheme: "bearer" },
        },
      },
    });
    expect(validPatch.status).toBe(200);
    expect(touchedSync).toBe(true);
  });

  test("route schemas reject invalid adapter_overrides and apply tokenizer defaults", () => {
    const validCreate = createRouteSchema.parse({
      model_name: "model-alpha",
      channel_id: channelId,
      upstream_model: "upstream-alpha",
      adapter_overrides: {
        tokenizer: { plugin_id: tokenizerId },
        request_transforms: [{ op: "clamp", path: "temperature", min: 0, max: 1 }],
      },
    });
    expect(validCreate.adapter_overrides.tokenizer).toEqual({
      plugin_id: tokenizerId,
      mode: "shadow",
    });

    expect(
      createRouteSchema.safeParse({
        model_name: "model-alpha",
        channel_id: channelId,
        upstream_model: "upstream-alpha",
        adapter_overrides: { media_dialect: "legacy" },
      }).success,
    ).toBe(false);

    expect(
      updateRouteSchema.safeParse({
        adapter_overrides: {
          request_transforms: [{ op: "clamp", path: "temperature", min: 2, max: 1 }],
        },
      }).success,
    ).toBe(false);

    expect(
      updateRouteSchema.safeParse({
        adapter_overrides: { tokenizer: { plugin_id: "invalid-uuid" } },
      }).success,
    ).toBe(false);
  });

  test("POST /providers/preview validates request payloads locally before forwarding to Gateway", async () => {
    const forwarded: Record<string, unknown>[] = [];
    const app = createValidationApp({
      onPreviewProvider: (body) => {
        forwarded.push(body);
        return { preview: "ok" };
      },
    });

    const missingProvider = await postJson(app, "POST", "/providers/preview", {
      base_url: "https://api.example.test/v1",
      upstream_model: "model-alpha",
      probe_sample: true,
    });
    expect(missingProvider.status).toBe(400);

    const invalidOverrides = await postJson(app, "POST", "/providers/preview", {
      provider: "openai",
      base_url: "https://api.example.test/v1",
      upstream_model: "model-alpha",
      probe_sample: true,
      adapter_overrides: { model_list_probe: { path: "//evil.test/models" } },
    });
    expect(invalidOverrides.status).toBe(400);
    expect(forwarded).toHaveLength(0);

    const validPreview = await postJson(app, "POST", "/providers/preview", {
      provider: "openai",
      base_url: "https://api.example.test/v1",
      upstream_model: "model-alpha",
      probe_sample: true,
    });
    expect(validPreview.status).toBe(200);
    expect(forwarded).toHaveLength(1);
    expect(forwarded[0]).toMatchObject({
      provider: "openai",
      operation: "chat",
      stream: false,
      probe_sample: true,
    });
  });
});
