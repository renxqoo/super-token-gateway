import { activateGatewayFixtureChannel } from "./helpers/channel-fixture.ts";
import { expect, test } from "bun:test";
import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  db,
  fakeUpstream,
  internalCall,
  makeConfig,
  registerRoutingFixture,
  setup,
} from "./smart-routing-fixture.ts";

registerRoutingFixture();

const cloudCredentialCases = [
  {
    kind: "azure",
    valid: { apiKey: "fixture-key", apiVersion: "2024-10-21" },
    invalid: { apiKey: "fixture-key", apiVersion: "2024-10" },
    replacement: { apiKey: "replacement-key", apiVersion: "2024-10-21" },
  },
  {
    kind: "bedrock",
    valid: { accessKeyId: "Fixture123", secretAccessKey: "FixtureSecret456", region: "us-east-1" },
    invalid: { accessKeyId: "Fixture123", secretAccessKey: "FixtureSecret456", region: "us-east" },
    replacement: { accessKeyId: "Fixture789", secretAccessKey: "OtherSecret", region: "us-west-2" },
  },
  {
    kind: "vertex",
    valid: { access_token: "fixture-token", expires_at: "2099-01-01T00:00:00Z" },
    invalid: { access_token: "fixture-token", expires_at: "2000-01-01T00:00:00Z" },
    replacement: { access_token: "replacement-token", expires_at: "2099-01-01T00:00:00Z" },
  },
] as const;

for (const { kind, valid, invalid, replacement } of cloudCredentialCases) {
  test(`property: ${kind} rejects invalid credentials without changing the channel catalog`, async () => {
    const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
    try {
      await runtime.start();
      const supplier = await internalCall(
        runtime.internalApp,
        "PUT",
        "/internal/v1/upstream-accounts",
        {
          name: `credential-fixture-${kind}`,
        },
      );
      expect(supplier.status).toBe(200);
      const name = `credential-channel-${kind}`;
      const save = (credentials: unknown, changes?: { id: unknown; state: string }) =>
        internalCall(runtime.internalApp, "PUT", "/internal/v1/channels", {
          account_id: supplier.data.id,
          name,
          adapter_version_id: builtinAdapterVersionId(kind),
          base_url: "https://cloud.invalid",
          api_key: JSON.stringify(credentials),
          ...changes,
        });
      const channel = async () => {
        const result = await internalCall(runtime.internalApp, "GET", "/internal/v1/channels");
        expect(result.status).toBe(200);
        return (result.data.items as Record<string, unknown>[]).find((item) => item.name === name);
      };
      const rejection = { status: 422, data: { error: { code: "invalid_cloud_credentials" } } };
      expect(await save(invalid)).toMatchObject(rejection);
      expect(await channel()).toBeUndefined();
      const created = await save(valid);
      expect(created.status).toBe(200);
      const before = await channel();
      expect(before).toMatchObject({ id: created.data.id, state: "ACTIVE" });
      const change = { id: created.data.id, state: "PAUSED" };
      expect(await save(invalid, change)).toMatchObject(rejection);
      expect(await channel()).toEqual(before);
      expect(await save(replacement, change)).toMatchObject({
        status: 200,
        data: { id: created.data.id, state: "PAUSED" },
      });
      expect(await channel()).toMatchObject({ id: created.data.id, state: "PAUSED" });
    } finally {
      await runtime.close();
    }
  });
}

test.each(["openai", "anthropic", "gemini"])(
  "a Bedrock channel with the routing tag %s still validates the bound adapter's credentials",
  async (kind) => {
    const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
    try {
      await runtime.start();
      const supplier = await internalCall(
        runtime.internalApp,
        "PUT",
        "/internal/v1/upstream-accounts",
        {
          name: `channel-label-provider-${kind}`,
        },
      );
      expect(supplier.status).toBe(200);
      const save = (input: Record<string, unknown>) =>
        internalCall(runtime.internalApp, "PUT", "/internal/v1/channels", {
          account_id: supplier.data.id,
          name: `fixed-provider-label-${kind}`,
          base_url: "https://provider.invalid",
          ...input,
        });
      const credentials = JSON.stringify({
        accessKeyId: "FixtureAccess123",
        secretAccessKey: "FixtureSecret456",
        region: "us-east-1",
      });
      const created = await save({
        adapter_version_id: builtinAdapterVersionId("bedrock"),
        api_key: credentials,
      });
      expect(created.status, JSON.stringify(created.data)).toBe(200);
      const edit = { id: created.data.id, routing_policy: { tags: [kind] } };
      expect(await save({ ...edit, api_key: "bearer-only-fixture" })).toMatchObject({
        status: 422,
        data: { error: { code: "invalid_cloud_credentials" } },
      });
      expect(await save({ ...edit, api_key: credentials })).toMatchObject({
        status: 200,
        data: {
          routing_policy: { tags: [kind] },
          adapter_version_id: created.data.adapter_version_id,
        },
      });
    } finally {
      await runtime.close();
    }
  },
);

test("symptom: provider preview rounds out-of-range decimals and permits multiplying candidates", async () => {
  const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
  try {
    await runtime.start();
    const client_body = { messages: [{ role: "user", content: "hi" }] };
    const preview = (overrides: Record<string, unknown>) =>
      internalCall(runtime.internalApp, "POST", "/internal/v1/providers/preview", {
        provider: "openai",
        upstream_model: "fixture",
        base_url: "https://example.invalid",
        client_body,
        ...overrides,
      });
    const request_policy = {
      upstream: { chat: { parameter_ranges: { temperature: { maximum: 0.1 } } } },
    };
    expect(
      (await preview({ client_body: { ...client_body, temperature: 0.1 }, request_policy })).status,
    ).toBe(200);
    const rawJson = (JSON as JSON & { rawJSON: (source: string) => unknown }).rawJSON;
    const tooHigh = await preview({
      client_body: { ...client_body, temperature: rawJson("0.10000000000000001") },
      request_policy,
    });
    const raised = await preview({
      adapter_overrides: { request_transforms: [{ op: "force_set", path: "n", value: 2 }] },
    });
    expect(tooHigh).toMatchObject({
      status: 422,
      data: { error: { code: "unsupported_capability" } },
    });
    expect(raised).toMatchObject({ status: 422, data: { error: { code: "billing_ceiling" } } });
  } finally {
    await runtime.close();
  }
});

test("symptom: preview accepts an invalid input bound or candidate count that a transform would remove", async () => {
  const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
  try {
    await runtime.start();
    const preview = (
      fields: Record<string, unknown>,
      adapter_overrides?: Record<string, unknown>,
    ) =>
      internalCall(runtime.internalApp, "POST", "/internal/v1/providers/preview", {
        provider: "openai",
        upstream_model: "fixture",
        base_url: "https://example.invalid",
        client_body: { messages: [{ role: "user", content: "hi" }], ...fields },
        adapter_overrides,
      });
    expect(await preview({ max_completion_tokens: -1 })).toMatchObject({
      status: 400,
      data: { error: { code: "invalid_request" } },
    });
    const dropped = { request_transforms: [{ op: "drop", path: "n" }] };
    expect((await preview({ n: 1 }, dropped)).status).toBe(200);
    expect(await preview({ n: 2 }, dropped)).toMatchObject({
      status: 422,
      data: { error: { code: "billing_ceiling" } },
    });
  } finally {
    await runtime.close();
  }
});

test("symptom: preview uses different stream modes for SSE headers and the provider body", async () => {
  const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
  try {
    await runtime.start();
    const preview = (stream: boolean, clientStream?: boolean) =>
      internalCall(runtime.internalApp, "POST", "/internal/v1/providers/preview", {
        provider: "openai",
        upstream_model: "fixture",
        base_url: "https://example.invalid",
        stream,
        client_body: { messages: [{ role: "user", content: "hi" }], stream: clientStream },
      });
    expect(await preview(true)).toMatchObject({
      status: 200,
      data: {
        prepared_request: { body: { stream: true }, headers: { accept: "text/event-stream" } },
      },
    });
    expect(await preview(false, true)).toMatchObject({
      status: 200,
      data: {
        prepared_request: { body: { stream: false } },
      },
    });
  } finally {
    await runtime.close();
  }
});

test("symptom: preview rejects an exact mock usage count above the JavaScript safe integer bound", async () => {
  const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
  try {
    await runtime.start();
    const { rawJSON } = JSON as JSON & { rawJSON(source: string): unknown };
    for (const literal of [
      "0",
      "9007199254740991",
      "9007199254740992",
      "9007199254740993",
      "1".padEnd(38, "9"),
    ]) {
      const response = await internalCall(
        runtime.internalApp,
        "POST",
        "/internal/v1/providers/preview",
        {
          provider: "openai",
          upstream_model: "fixture",
          base_url: "https://example.invalid",
          client_body: { messages: [{ role: "user", content: "hi" }] },
          mock_upstream_response: {
            body: {
              id: "chat-usage",
              model: "fixture",
              choices: [
                {
                  index: 0,
                  finish_reason: "stop",
                  message: { role: "assistant", content: "hello" },
                },
              ],
              usage: { prompt_tokens: rawJSON(literal), completion_tokens: 2 },
            },
          },
        },
      );
      expect(response).toMatchObject({
        status: 200,
        data: {
          decoded_response: {
            extracted_usage: { input_tokens: literal, output_tokens: "2" },
          },
        },
      });
    }
  } finally {
    await runtime.close();
  }
});

test.each([false, true])(
  "symptom: a declarative release without a sample bypasses the route policy (stream-only=%s)",
  async (streamOnly) => {
    const upstream = fakeUpstream("provider-preflight");
    const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
    try {
      await runtime.start();
      const f = await setup(runtime, [upstream]);
      const putRoute = await internalCall(runtime.internalApp, "PUT", "/internal/v1/routes", {
        id: f.routes[0]!.id,
        model_name: f.model,
        channel_id: f.channels[0]!.id,
        upstream_model: "m",
        operation_allowlist: ["chat"],
        billing_price_id: f.customer.id,
        cost_version_id: f.supplierPrices[0]!.id,
        request_policy: {
          upstream: streamOnly
            ? { responses: { blocked_parameters: ["input"] } }
            : { chat: { blocked_parameters: ["temperature"] } },
        },
      });
      expect(putRoute.status, JSON.stringify(putRoute.data)).toBe(200);
      const draft = await internalCall(runtime.internalApp, "PUT", "/internal/v1/plugins", {
        name: `provider-preflight-${streamOnly}`,
        version: "1",
        capability: "PROVIDER",
        kind: "DECLARATIVE",
        provider_config: {
          base_dialect: "openai_chat",
          usage_dialect: "openai",
          auth: { scheme: "bearer" },
          endpoints: {
            chat: {
              path: "/v1/chat/completions",
              ...(streamOnly ? { stream_path: "/v1/responses" } : {}),
            },
          },
          ...(!streamOnly
            ? { request_transforms: [{ op: "force_set", path: "temperature", value: 0.4 }] }
            : {}),
        },
      });
      expect(draft.status, JSON.stringify(draft.data)).toBe(200);
      const denied = await internalCall(
        runtime.internalApp,
        "POST",
        "/internal/v1/plugin-releases/validate",
        {
          id: crypto.randomUUID(),
          expected_epoch: runtime.snapshot.get().epoch,
          targets: [{ channel_id: f.channels[0]!.id, adapter_version_id: draft.data.id }],
        },
      );
      expect(denied).toMatchObject({
        status: 422,
        data: {
          error: {
            code: "unsupported_capability",
            message: expect.stringContaining(streamOnly ? "input" : "temperature"),
          },
        },
      });
      expect(upstream.calls()).toBe(0);
    } finally {
      await runtime.close();
      await upstream.server.stop(true);
    }
  },
);

test.each(["generated", "generated-messages", "unary-only", "numeric-sample"] as const)(
  "symptom: declarative preflight does not respect the live contract for %s",
  async (mode) => {
    const upstream = fakeUpstream(`preflight-${mode}`);
    const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
    try {
      await runtime.start();
      const operation = mode === "generated-messages" ? "messages" : "chat";
      const f = await setup(runtime, [upstream], {
        operation,
        providerKind: operation === "messages" ? "anthropic" : "openai",
      });
      const policy =
        mode === "unary-only"
          ? {
              blocked_parameters: ["stream"],
              upstream: { responses: { blocked_parameters: ["input"] } },
            }
          : mode === "numeric-sample"
            ? { upstream: { chat: { parameter_ranges: { temperature: { maximum: 0.1 } } } } }
            : mode === "generated-messages"
              ? { upstream: { messages: { parameter_ranges: { max_tokens: { minimum: 32 } } } } }
              : {
                  upstream: {
                    chat: {
                      allowed_parameters: ["messages", "model", "max_completion_tokens", "stream"],
                    },
                  },
                };
      const route = await internalCall(runtime.internalApp, "PUT", "/internal/v1/routes", {
        id: f.routes[0]!.id,
        model_name: f.model,
        channel_id: f.channels[0]!.id,
        upstream_model: "m",
        operation_allowlist: [operation],
        billing_price_id: f.customer.id,
        cost_version_id: f.supplierPrices[0]!.id,
        request_policy: policy,
      });
      expect(route.status, JSON.stringify(route.data)).toBe(200);
      const draft = await internalCall(runtime.internalApp, "PUT", "/internal/v1/plugins", {
        name: `preflight-${mode}`,
        version: "1",
        capability: "PROVIDER",
        kind: "DECLARATIVE",
        provider_config: {
          base_dialect: operation === "messages" ? "anthropic_messages" : "openai_chat",
          usage_dialect: operation === "messages" ? "anthropic" : "openai",
          auth: { scheme: "bearer" },
          endpoints: {
            [operation]: {
              path: operation === "messages" ? "/v1/messages" : "/v1/chat/completions",
              ...(mode === "unary-only" ? { stream_path: "/v1/responses" } : {}),
            },
          },
        },
      });
      expect(draft.status, JSON.stringify(draft.data)).toBe(200);
      const sample = { messages: [{ role: "user", content: "hello" }] };
      const validate = (request?: Record<string, unknown>) =>
        internalCall(runtime.internalApp, "POST", "/internal/v1/plugin-releases/validate", {
          id: crypto.randomUUID(),
          expected_epoch: runtime.snapshot.get().epoch,
          targets: [{ channel_id: f.channels[0]!.id, adapter_version_id: draft.data.id }],
          ...(request ? { samples: { [String(draft.data.id)]: { request } } } : {}),
        });
      const accepted = await validate(mode.startsWith("generated") ? undefined : sample);
      expect(accepted.status, JSON.stringify(accepted.data)).toBe(200);
      expect(upstream.calls()).toBe(0);
      if (mode === "numeric-sample") {
        const key = await internalCall(runtime.internalApp, "PUT", "/internal/v1/api-keys", {
          billing_account_id: f.billingAccountId,
          name: "preflight-live",
        });
        expect(key.status).toBe(200);
        const release = await internalCall(
          runtime.internalApp,
          "POST",
          "/internal/v1/plugin-releases",
          {
            id: crypto.randomUUID(),
            expected_epoch: runtime.snapshot.get().epoch,
            targets: [{ channel_id: f.channels[0]!.id, adapter_version_id: draft.data.id }],
            samples: { [String(draft.data.id)]: { request: sample } },
          },
        );
        expect(release.status, JSON.stringify(release.data)).toBe(200);
        await activateGatewayFixtureChannel(runtime, String(f.channels[0]!.id), (body) =>
          internalCall(runtime.internalApp, "PUT", "/internal/v1/channels", body),
        );
        const rawJson = (JSON as JSON & { rawJSON: (source: string) => unknown }).rawJSON;
        for (const [literal, allowed] of [
          ["0", true],
          ["0.09999999999999999", true],
          ["0.1", true],
          ["0.10000000000000001", false],
          ["0.100001", false],
        ] as const) {
          const input = { ...sample, temperature: rawJson(literal) };
          const before = upstream.calls();
          const preview = await internalCall(
            runtime.internalApp,
            "POST",
            "/internal/v1/providers/preview",
            {
              adapter_version_id: draft.data.id,
              upstream_model: "m",
              base_url: upstream.url,
              request_policy: policy,
              client_body: input,
            },
          );
          const checked = await validate(input);
          expect(preview.status, JSON.stringify(preview.data)).toBe(allowed ? 200 : 422);
          expect(checked.status, JSON.stringify(checked.data)).toBe(allowed ? 200 : 422);
          expect(upstream.calls()).toBe(before);
          const live = await runtime.publicApp.fetch(
            new Request("http://gateway.local/v1/chat/completions", {
              method: "POST",
              headers: {
                authorization: `Bearer ${key.data.key}`,
                "content-type": "application/json",
              },
              body: JSON.stringify({ ...input, model: f.model }),
            }),
          );
          const reply = (await live.json()) as { error?: { code: string } };
          expect(live.status, JSON.stringify(reply)).toBe(allowed ? 200 : 422);
          if (!allowed) {
            expect(checked.data).toMatchObject({ error: { code: "unsupported_capability" } });
            expect(reply.error).toBeDefined();
          }
          expect(upstream.calls()).toBe(before + Number(allowed));
        }
      }
    } finally {
      await runtime.close();
      await upstream.server.stop(true);
    }
  },
);
