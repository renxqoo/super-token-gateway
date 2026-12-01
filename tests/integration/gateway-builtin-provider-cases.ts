import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import type { DeclarativeProviderConfig } from "@gateway/ledger";
import { getBuiltinProvider, listBuiltinProviders } from "@gateway/plugin-engine";
import { makeConfig, db, internalCall } from "./gateway-fixture.ts";
import { withBuiltinProviderFixture } from "./gateway-builtin-provider-fixture.ts";

export function registerGatewayBuiltinProviderCases() {
  test("OpenAI and Anthropic use the new builtin model profiles and remove the old catalog revisions", async () => {
    const runtime = createGatewayRuntime({ config: makeConfig(), db });
    try {
      await runtime.start();
      const samples = [
        {
          provider: "openai",
          model: "gpt-5.2-2025-12-11",
          operation: "messages",
          tuning: { output_config: { effort: "xhigh" } },
          expected: { reasoning_effort: "xhigh" },
        },
        {
          provider: "anthropic",
          model: "claude-opus-4-6",
          operation: "chat",
          tuning: { reasoning_effort: "high" },
          expected: { thinking: { type: "adaptive" }, output_config: { effort: "high" } },
        },
      ];
      for (const { provider, model, operation, tuning, expected } of samples) {
        const preset = getBuiltinProvider(provider)!;
        const rows = await db<
          {
            id: string;
            version: string;
            digest: string;
            provider_config: DeclarativeProviderConfig;
          }[]
        >`SELECT id, version, digest, provider_config FROM public.plugins
          WHERE name = ${provider} AND builtin ORDER BY version`;
        expect(rows.map((row) => row.version)).toEqual(["builtin:1.1.0"]);
        const [row] = rows;
        expect(row!.provider_config).toEqual(preset.provider_config);
        expect(row!.digest).toBe(preset.digest);
        const preview = await internalCall(
          runtime.internalApp,
          "POST",
          "/internal/v1/providers/preview",
          {
            provider,
            provider_plugin_id: row!.id,
            base_url: `http://127.0.0.1:9088/${provider}`,
            operation,
            upstream_model: model,
            output_bound: 64,
            client_body: {
              messages: [{ role: "user", content: "Hello" }],
              ...tuning,
            },
          },
        );
        expect(preview.status, JSON.stringify(preview.data)).toBe(200);
        expect(preview.data.prepared_request).toMatchObject({ body: expected });
      }
    } finally {
      await runtime.close();
    }
  });

  test("Provider refunds accept precise string codes and reject unsafe number codes", async () => {
    const runtime = createGatewayRuntime({ config: makeConfig(), db });
    try {
      await runtime.start();
      const draft = {
        name: "precise-refund-rules",
        version: "1",
        capability: "PROVIDER",
        kind: "DECLARATIVE",
        provider_config: {
          base_dialect: "passthrough",
          usage_dialect: "custom",
          auth: { scheme: "none" },
          endpoints: { videos: { path: "/generate" } },
          async_task_config: {
            query_path: "/status",
            refundable_system_error_codes: [Number.MAX_SAFE_INTEGER + 1],
          },
        },
      };
      const publish = (body: unknown) =>
        internalCall(runtime.internalApp, "PUT", "/internal/v1/plugins", body);
      const invalid = await publish(draft);
      expect(invalid.status).toBe(400);
      expect(invalid.data.error).toMatchObject({ code: "validation_error" });
      const exact = await publish({
        ...draft,
        provider_config: {
          ...draft.provider_config,
          async_task_config: {
            ...draft.provider_config.async_task_config,
            refundable_system_error_codes: ["9007199254740993"],
          },
        },
      });
      expect(exact.status).toBe(200);
      expect(exact.data.provider_config).toMatchObject({
        async_task_config: { refundable_system_error_codes: ["9007199254740993"] },
      });
    } finally {
      await runtime.close();
    }
  });

  test("Provider preview and plugin configuration share model profile validation", async () => {
    const runtime = createGatewayRuntime({ config: makeConfig(), db });
    try {
      await runtime.start();
      const preview = {
        provider: "gemini",
        base_url: "http://127.0.0.1:9088/gemini",
        operation: "chat",
        upstream_model: "regional-deployment",
        client_body: { messages: [{ role: "user", content: "Hello" }], reasoning_effort: "high" },
        channel_adapter_config: {
          model_profile: { reasoning: { kind: "level", values: ["low"] } },
        },
      };
      const rejected = await internalCall(
        runtime.internalApp,
        "POST",
        "/internal/v1/providers/preview",
        preview,
      );
      expect(rejected.status).toBe(422);
      const overridden = await internalCall(
        runtime.internalApp,
        "POST",
        "/internal/v1/providers/preview",
        {
          ...preview,
          adapter_overrides: {
            model_profile: {
              reasoning: {
                kind: "budget",
                minimum: 128,
                can_disable: false,
                budgets: { high: 1024 },
              },
            },
          },
        },
      );
      expect(overridden.status, JSON.stringify(overridden.data)).toBe(200);
      expect(overridden.data.prepared_request).toMatchObject({
        body: { generationConfig: { thinkingConfig: { thinkingBudget: 1024 } } },
      });
      const boundedPreview = {
        ...preview,
        client_body: { ...preview.client_body, max_completion_tokens: 512 },
        output_bound: 2048,
        adapter_overrides: {
          model_profile: {
            reasoning: {
              kind: "budget",
              minimum: 128,
              can_disable: false,
              budgets: { high: 4096 },
            },
          },
          request_transforms: [
            { op: "force_set", path: "generationConfig.maxOutputTokens", value: 768 },
          ],
        },
      };
      const capped = await internalCall(
        runtime.internalApp,
        "POST",
        "/internal/v1/providers/preview",
        boundedPreview,
      );
      expect(capped.status, JSON.stringify(capped.data)).toBe(200);
      expect(capped.data.prepared_request).toMatchObject({
        body: {
          generationConfig: {
            maxOutputTokens: 512,
            thinkingConfig: { thinkingBudget: 511 },
          },
        },
      });
      const blocked = await internalCall(
        runtime.internalApp,
        "POST",
        "/internal/v1/providers/preview",
        {
          ...boundedPreview,
          request_policy: {
            upstream: {
              gemini: {
                parameter_ranges: {
                  "generationConfig.thinkingConfig.thinkingBudget": { maximum: 256 },
                },
              },
            },
          },
        },
      );
      expect(blocked.status, JSON.stringify(blocked.data)).toBe(422);
      expect(blocked.data.error).toMatchObject({ code: "unsupported_capability" });
      const wrong = await internalCall(runtime.internalApp, "PUT", "/internal/v1/plugins", {
        name: "invalid-model-profile",
        version: "1.0.0",
        capability: "PROVIDER",
        kind: "DECLARATIVE",
        provider_config: {
          base_dialect: "gemini",
          usage_dialect: "gemini",
          auth: { scheme: "none" },
          endpoints: { default: { path: "/generate" } },
          model_profiles: {
            "regional-deployment": {
              reasoning: {
                kind: "budget",
                minimum: 128,
                can_disable: false,
                budgets: { high: 64 },
              },
            },
          },
        },
      });
      expect(wrong.status, JSON.stringify(wrong.data)).toBe(400);
    } finally {
      await runtime.close();
    }
  });

  test("all builtin provider presets complete JSON and SSE requests through independent upstream fixtures", async () => {
    await withBuiltinProviderFixture(
      async ({ runtime, providers, key, addModel, requestCount }) => {
        expect(
          listBuiltinProviders()
            .map((provider) => provider.name)
            .sort(),
        ).toEqual([...providers].sort());
        for (const provider of providers) {
          const model = `builtin-${provider}`;
          const output = `response from ${provider}`;
          await addModel(model, [
            { provider, upstreamModel: `fixture-${provider}`, scenario: { output } },
          ]);
          for (const stream of [false, true]) {
            const response = await runtime.publicApp.fetch(
              new Request("http://gw.local/v1/chat/completions", {
                method: "POST",
                headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
                body: JSON.stringify({
                  model,
                  stream,
                  max_completion_tokens: 32,
                  messages: [{ role: "user", content: "Hello" }],
                }),
              }),
            );
            const wire = await response.text();
            const mode = `${provider} ${stream ? "stream" : "JSON"}`;
            expect(response.status, `${mode}: ${wire}`).toBe(200);
            if (stream) {
              const data = wire.split("\n").filter((line) => line.startsWith("data: "));
              const content = data
                .filter((line) => line !== "data: [DONE]")
                .map((line) => {
                  const frame = JSON.parse(line.slice(6)) as {
                    choices?: { delta?: { content?: string } }[];
                  };
                  return frame.choices?.[0]?.delta?.content ?? "";
                })
                .join("");
              expect(content, mode).toBe(output);
              expect(data.at(-1), mode).toBe("data: [DONE]");
            } else {
              expect(JSON.parse(wire).choices[0].message.content, mode).toBe(output);
            }
            const billing = await runtime.queries.getRequestBilling(
              response.headers.get("x-request-id")!,
            );
            expect(billing.charge?.usage, mode).toMatchObject({
              input_tokens: "7",
              cached_input_tokens: "3",
              output_tokens: "5",
            });
          }
        }

        expect(requestCount()).toBe(30);
        expect(await runtime.ledger.auditConservation()).toMatchObject({
          ok: true,
          open_holds: 0,
          unknown_holds: 0,
        });
      },
    );
  });

  test("Responses tool image reaches native Responses, Claude, and compatible Chat in JSON and SSE", async () => {
    await withBuiltinProviderFixture(async ({ runtime, key, addModel, requests }) => {
      const imageUrl = "https://example.invalid/screenshot.png";
      const input = [
        { type: "message", role: "user", content: "Read the screenshot" },
        { type: "function_call", call_id: "call_image", name: "capture", arguments: "{}" },
        {
          type: "function_call_output",
          call_id: "call_image",
          output: [
            { type: "input_text", text: "Captured image" },
            { type: "input_image", image_url: imageUrl },
          ],
        },
      ];
      for (const [provider, path] of [
        ["openai", "/openai/v1/responses"],
        ["anthropic", "/anthropic/v1/messages"],
        ["minimax", "/minimax/v1/text/chatcompletion_v2"],
      ] as const) {
        const model = `image-tool-${provider}`;
        await addModel(
          model,
          [
            {
              provider,
              upstreamModel: model,
              scenario: { output: `received by ${provider}` },
              ...(provider === "minimax" ? { requestPolicy: { conversion_mode: "compat" } } : {}),
            },
          ],
          ["responses"],
        );
        for (const stream of [false, true]) {
          const response = await runtime.publicApp.fetch(
            new Request("http://gw.local/v1/responses", {
              method: "POST",
              headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
              body: JSON.stringify({ model, stream, input, store: false, max_output_tokens: 32 }),
            }),
          );
          const wire = await response.text();
          expect(response.status, `${provider} stream=${stream}: ${wire}`).toBe(200);
          expect(wire).toContain(`received by ${provider}`);
          if (stream) expect(wire).toContain("event: response.completed");
          const captured = requests.at(-1)!;
          expect(captured.path).toBe(path);
          if (provider === "openai") {
            expect(captured.body.input).toEqual(input);
          } else if (provider === "anthropic") {
            expect(captured.body.messages).toEqual([
              { role: "user", content: [{ type: "text", text: "Read the screenshot" }] },
              {
                role: "assistant",
                content: [{ type: "tool_use", id: "call_image", name: "capture", input: {} }],
              },
              {
                role: "user",
                content: [
                  {
                    type: "tool_result",
                    tool_use_id: "call_image",
                    content: [
                      { type: "text", text: "Captured image" },
                      { type: "image", source: { type: "url", url: imageUrl } },
                    ],
                  },
                ],
              },
            ]);
          } else {
            expect(captured.body.messages).toMatchObject([
              { role: "user" },
              { role: "assistant", tool_calls: [{ id: "call_image" }] },
              { role: "tool", tool_call_id: "call_image", content: "Captured image" },
              {
                role: "user",
                content: [{ type: "text" }, { type: "image_url", image_url: { url: imageUrl } }],
              },
            ]);
            expect(response.headers.get("x-gateway-dropped-fields")).toBe(
              "function_call_output.image_role",
            );
          }
          const billing = await runtime.queries.getRequestBilling(
            response.headers.get("x-request-id")!,
          );
          expect(billing.charge?.usage).toMatchObject({ output_tokens: "5" });
        }
      }
      expect(requests).toHaveLength(6);
      expect(await runtime.ledger.auditConservation()).toMatchObject({
        ok: true,
        open_holds: 0,
        unknown_holds: 0,
      });
    });
  });
}
