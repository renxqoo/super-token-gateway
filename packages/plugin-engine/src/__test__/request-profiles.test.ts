import { expect, test } from "bun:test";
import type { Protocol } from "@gateway/ai/values";
import type { AdapterOverrides } from "@gateway/ledger";
import { resolveProviderPlugin } from "../index.ts";
import {
  assertSafeEndpointTemplate,
  mergeOverridesForResolved,
  prepareProviderPayload,
  renderEndpointUrl,
  upstreamProtocolFor,
} from "@gateway/ai";

const conversation = { messages: [{ role: "user", content: "Solve it" }] };
const loss = expect.objectContaining({ status: 422, code: "conversion_loss" });

test("symptom: a custom Gemini dialect inherits reasoning rules without declaring a model profile", () => {
  const builtin = resolveProviderPlugin("gemini", null, null)!;
  if (builtin.kind !== "DECLARATIVE") throw new Error("Expected declarative fixture");
  const { model_profiles: _profiles, ...config } = builtin.config;
  const resolved = { ...builtin, name: "custom-google-dialect", config };
  const model = "gemini-2.5-pro";
  expect(() =>
    prepareProviderPayload({
      resolved,
      merged: mergeOverridesForResolved(resolved, model),
      operation: "chat",
      upstreamProtocol: "gemini",
      upstreamModel: model,
      clientBody: { ...conversation, reasoning_effort: "low" },
      isStream: false,
    }),
  ).toThrow(loss);
});

function prepare(
  provider: string,
  model: string,
  operation: Protocol,
  body: Record<string, unknown>,
  mode: "strict" | "compat" = "strict",
  channel?: AdapterOverrides,
  route?: AdapterOverrides,
) {
  const resolved = resolveProviderPlugin(provider, null, null)!;
  return prepareProviderPayload({
    resolved,
    merged: mergeOverridesForResolved(resolved, model, channel, route),
    operation,
    upstreamProtocol: upstreamProtocolFor(resolved, operation, model),
    upstreamModel: model,
    clientBody: body,
    isStream: false,
    conversionMode: mode,
  }).payload;
}

test.each([
  ["gemini-3.1-pro-preview", "high", { thinkingLevel: "HIGH" }],
  ["gemini-3-flash-preview", "minimal", { thinkingLevel: "MINIMAL" }],
  ["gemini-3.7-flash", "medium", { thinkingLevel: "MEDIUM" }],
  ["gemini-4-hydrogen", "xhigh", { thinkingLevel: "XHIGH" }],
  ["gemini-2.5-flash", "none", { thinkingBudget: 0 }],
  ["gemini-2.5-flash-lite", "minimal", { thinkingBudget: 512 }],
  ["gemini-2.5-pro", "low", { thinkingBudget: 1024 }],
  ["models/gemini-2.5-pro", "low", { thinkingBudget: 1024 }],
] as const)(
  "Chat effort %s %s maps to the target Gemini native control",
  (model, effort, thinkingConfig) => {
    expect(
      prepare("gemini", model, "chat", { ...conversation, reasoning_effort: effort })
        .generationConfig,
    ).toEqual({ thinkingConfig });
  },
);

test.each([
  ["gemini-3-pro-preview", "medium"],
  ["gemini-3.7-flash", "minimal"],
  ["gemini-3.8-flash", "none"],
  ["gemini-4-carbon", "xhigh"],
  ["gemini-2.5-pro", "none"],
  ["unknown-gemini-deployment", "high"],
] as const)("Gemini %s rejects unsupported %s reasoning without downgrading", (model, effort) => {
  for (const mode of ["strict", "compat"] as const) {
    expect(() =>
      prepare("gemini", model, "chat", { ...conversation, reasoning_effort: effort }, mode),
    ).toThrow(loss);
  }
});

test.each([
  ["gpt-5.2", "xhigh"],
  ["gpt-5.2-2025-12-11", "none"],
  ["o3", "medium"],
] as const)("OpenAI %s accepts the converted effort %s", (model, effort) => {
  const sent = prepare("openai", model, "messages", { ...conversation, output_config: { effort } });
  expect(sent.reasoning_effort).toBe(effort);
});

test.each([
  ["gpt-4.1", "high"],
  ["o3", "none"],
  ["gpt-5.2", "minimal"],
] as const)("OpenAI %s rejects the converted effort %s", (model, effort) => {
  expect(() =>
    prepare("openai", model, "messages", { ...conversation, output_config: { effort } }),
  ).toThrow(loss);
});

test("Claude 4.6 enables adaptive thinking for an explicit effort and Opus 5.5 rejects none", () => {
  expect(
    prepare("anthropic", "claude-sonnet-4-6", "chat", {
      ...conversation,
      reasoning_effort: "high",
    }),
  ).toMatchObject({ thinking: { type: "adaptive" }, output_config: { effort: "high" } });
  expect(prepare("anthropic", "claude-opus-4-6", "chat", conversation).thinking).toBeUndefined();
  expect(
    prepare("anthropic", "claude-opus-5-5", "chat", { ...conversation, reasoning_effort: "xhigh" })
      .output_config,
  ).toEqual({ effort: "xhigh" });
  expect(() =>
    prepare("anthropic", "claude-opus-5-5", "chat", { ...conversation, reasoning_effort: "none" }),
  ).toThrow(loss);
});

test("route reasoning profiles replace channel settings before encoding a custom Gemini deployment", () => {
  const channel = {
    model_profile: { reasoning: { kind: "level", values: ["low"] } },
  } satisfies AdapterOverrides;
  const body = { ...conversation, reasoning_effort: "high" };
  expect(() => prepare("gemini", "custom-deployment", "chat", body, "strict", channel)).toThrow(
    loss,
  );
  const route = {
    model_profile: {
      reasoning: { kind: "budget", minimum: 128, can_disable: false, budgets: { high: 3072 } },
    },
  } satisfies AdapterOverrides;
  expect(
    prepare("gemini", "custom-deployment", "chat", body, "strict", channel, route).generationConfig,
  ).toEqual({ thinkingConfig: { thinkingBudget: 3072 } });
});

test("symptom: the channel or route's adaptive default is ignored in favor of a fixed level", () => {
  const model = "gemini-3.8-flash";
  const body = { ...conversation, thinking: { type: "adaptive" } };
  const channel = {
    model_profile: { reasoning: { kind: "level", values: ["low"], adaptive_by_default: true } },
  } satisfies AdapterOverrides;
  const route = {
    model_profile: { reasoning: { kind: "level", values: ["low"], adaptive_by_default: false } },
  } satisfies AdapterOverrides;
  expect(prepare("gemini", model, "messages", body, "strict", channel).generationConfig).toEqual(
    {},
  );
  expect(() => prepare("gemini", model, "messages", body, "strict", channel, route)).toThrow(
    "thinking.type",
  );
});

test.each(["gemini", "anthropic"] as const)(
  "a %s reasoning budget leaves capacity for at least one answer token",
  (provider) => {
    const resolved = resolveProviderPlugin(provider, null, null)!;
    const route: AdapterOverrides = {
      model_profile: {
        reasoning: { kind: "budget", minimum: 128, can_disable: false, budgets: { high: 3072 } },
      },
    };
    for (const source of ["chat", "responses"] as const) {
      const model = `deployment-${source}`;
      for (const [cap, expected] of [
        [127, null],
        [128, null],
        [129, 128],
        [3072, 3071],
        [3073, 3072],
        [4096, 3072],
      ] as const) {
        const encode = () =>
          prepareProviderPayload({
            resolved,
            merged: mergeOverridesForResolved(resolved, model, undefined, route),
            operation: source,
            upstreamProtocol: provider === "gemini" ? "gemini" : "messages",
            upstreamModel: model,
            clientBody:
              source === "chat"
                ? { ...conversation, reasoning_effort: "high" }
                : { input: "Solve it", reasoning: { effort: "high" } },
            isStream: false,
            outputBound: cap,
          }).payload;
        if (expected === null) expect(encode).toThrow(loss);
        else if (provider === "gemini")
          expect(encode()).toMatchObject({
            generationConfig: { thinkingConfig: { thinkingBudget: expected } },
          });
        else expect(encode()).toMatchObject({ thinking: { budget_tokens: expected } });
      }
    }
  },
);

test.each([
  ["openai_chat", "/v1/chat/completions?client=/responses", undefined, undefined, "chat"],
  ["openai_chat", "/v1/chat/./completions?api-version=1", undefined, undefined, "chat"],
  ["openai_chat", "/v1/responses?client=/chat/completions", undefined, undefined, "responses"],
  ["openai_responses", "/v1/responses", undefined, "/v1/chat/completions", "chat"],
  ["openai_responses", "/inference/chatcompletion_v2", undefined, undefined, "responses"],
  ["openai_chat", "/v1/responses", "/v1/chat/completions", undefined, "chat"],
  ["openai_chat", "/v1/${operation}", undefined, undefined, "responses"],
  ["openai_chat", "/models/${encoded_model}/inference", undefined, undefined, "responses"],
] as const)(
  "symptom: %s misclassifies Responses endpoints %s, stream=%s, override=%s",
  (base_dialect, path, stream_path, override, expected) => {
    const builtin = resolveProviderPlugin("openai", null, null)!;
    if (builtin.kind !== "DECLARATIVE") throw new Error("Expected declarative fixture");
    const resolved = {
      ...builtin,
      config: {
        ...builtin.config,
        base_dialect,
        endpoints: {
          chat: { path: "/v1/chat/completions" },
          responses: { path, ...(stream_path !== undefined ? { stream_path } : {}) },
        },
      },
    };
    expect(
      upstreamProtocolFor(resolved, "responses", "fixture", stream_path !== undefined, override),
    ).toBe(expected);
  },
);

test.each(["chat", "responses", "messages", "gemini"] as const)(
  "the built-in MiniMax legacy endpoint receives Chat for %s in unary and streaming mode",
  (operation) => {
    const resolved = resolveProviderPlugin("minimax", null, null)!;
    if (resolved.kind !== "DECLARATIVE") throw new Error("Expected declarative MiniMax");
    const upstreamModel = "MiniMax-Text-01";
    const text = "legacy request";
    const messages = [{ role: "user", content: [{ type: "text", text }] }];
    for (const isStream of [false, true]) {
      const bodies = {
        chat: { messages, max_completion_tokens: 17, stream: isStream },
        responses: { input: text, max_output_tokens: 17, stream: isStream },
        messages: { messages, max_tokens: 17, stream: isStream },
        gemini: {
          contents: [{ role: "user", parts: [{ text }] }],
          generationConfig: { maxOutputTokens: 17 },
        },
      };
      const target = { operation, upstreamModel, isStream };
      const wire = upstreamProtocolFor(resolved, operation, upstreamModel, isStream);
      const url = renderEndpointUrl({
        ...target,
        config: resolved.config,
        baseUrl: "https://fixture.invalid",
      });
      const { payload } = prepareProviderPayload({
        ...target,
        resolved,
        merged: mergeOverridesForResolved(resolved, upstreamModel),
        upstreamProtocol: wire,
        clientBody: bodies[operation],
      });
      expect(url.pathname).toBe("/v1/text/chatcompletion_v2");
      expect(wire).toBe("chat");
      expect(payload).toMatchObject({
        model: upstreamModel,
        max_tokens: 17,
        stream: isStream,
        messages: [{ role: "user", content: [{ type: "text", text }] }],
      });
    }
  },
);

test("symptom: a private endpoint with a distinct query overrides the plugin's declared wire protocol", () => {
  const builtin = resolveProviderPlugin("openai", null, null)!;
  if (builtin.kind !== "DECLARATIVE") throw new Error("Expected declarative fixture");
  const resolved = {
    ...builtin,
    config: {
      ...builtin.config,
      endpoints: {
        chat: { path: "/inference" },
        responses: { path: "/inference?selection=secondary", protocol: "chat" as const },
      },
    },
  };
  expect(upstreamProtocolFor(resolved, "responses", "fixture")).toBe("chat");
  expect(upstreamProtocolFor(resolved, "responses", "fixture", false, "/v1/responses")).toBe(
    "responses",
  );
  expect(
    upstreamProtocolFor(
      resolved,
      "responses",
      "fixture",
      false,
      "/private-chat",
      undefined,
      "chat",
    ),
  ).toBe("chat");
});

test.each(["chat", "default"] as const)(
  "symptom: streaming Responses reusing the regular %s Chat address gets a Responses body",
  (chatEndpoint) => {
    const builtin = resolveProviderPlugin("openai", null, null)!;
    if (builtin.kind !== "DECLARATIVE") throw new Error("Expected declarative fixture");
    const resolved = {
      ...builtin,
      config: {
        ...builtin.config,
        endpoints: {
          [chatEndpoint]: {
            path: "/custom/chat?client=fixture",
            stream_path: "/custom/chat-stream",
          },
          responses: { path: "/v1/responses", stream_path: "/custom/chat?client=fixture" },
        },
      },
    };
    expect(upstreamProtocolFor(resolved, "responses", "fixture", false)).toBe("responses");
    expect(upstreamProtocolFor(resolved, "responses", "fixture", true)).toBe("chat");
  },
);

test.each([false, true])(
  "symptom: Responses and Chat URLs with distinct query selectors are treated as the same endpoint (stream=%s)",
  (stream) => {
    const builtin = resolveProviderPlugin("openai", null, null)!;
    if (builtin.kind !== "DECLARATIVE") throw new Error("Expected declarative fixture");
    const resolved = {
      ...builtin,
      config: {
        ...builtin.config,
        endpoints: {
          chat: { path: "/invoke", query: { format: "chat" } },
          responses: stream
            ? { path: "/invoke", query: { format: "chat" }, stream_query: { format: "responses" } }
            : { path: "/invoke", query: { format: "responses" } },
        },
      },
    };
    expect(upstreamProtocolFor(resolved, "responses", "fixture", stream)).toBe("responses");
  },
);

test.each(["deployment..v2", "model..beta", "release..1"])(
  "a valid Responses endpoint works when an unused Chat template cannot render %s",
  (model) => {
    const builtin = resolveProviderPlugin("openai", null, null)!;
    if (builtin.kind !== "DECLARATIVE") throw new Error("Expected declarative fixture");
    const resolved = {
      ...builtin,
      config: {
        ...builtin.config,
        endpoints: {
          chat: { path: "/deployment/${model}/invoke" },
          responses: { path: "/v2/infer" },
        },
      },
    };
    expect(upstreamProtocolFor(resolved, "responses", model, false)).toBe("responses");
  },
);

test("symptom: overriding an endpoint with its rendered URL loses its declared protocol", () => {
  const builtin = resolveProviderPlugin("openai", null, null)!;
  if (builtin.kind !== "DECLARATIVE") throw new Error("Expected declarative fixture");
  const resolved = {
    ...builtin,
    config: {
      ...builtin.config,
      base_dialect: "openai_responses",
      endpoints: { responses: { path: "/models/${encoded_model}/invoke", protocol: "chat" } },
    },
  } as const;
  expect(upstreamProtocolFor(resolved, "responses", "demo", false, "/models/demo/invoke")).toBe(
    "chat",
  );
});

test("symptom: provider path validation accepts a placeholder with hard-coded Gemini actions", () => {
  expect(() => assertSafeEndpointTemplate("/models/${encoded_model}:${stream_action}")).toThrow(
    "Unsupported endpoint template variable: stream_action",
  );
});

test.each([false, true])(
  "query-selected Chat override receives a Chat payload on an explicitly declared Responses endpoint (stream=%s)",
  (stream) => {
    const builtin = resolveProviderPlugin("openai", null, null)!;
    if (builtin.kind !== "DECLARATIVE") throw new Error("Expected declarative fixture");
    const resolved = {
      ...builtin,
      config: {
        ...builtin.config,
        endpoints: {
          chat: { path: "/invoke?format=chat&region=north" },
          responses: {
            path: "/invoke?format=responses&region=north",
            protocol: "responses" as const,
          },
        },
      },
    };
    for (const expected of ["chat", "responses"] as const) {
      const variants: AdapterOverrides[] = [
        { path_override: `/invoke?region=north&format=${expected}` },
        { path_override: `/invoke?format=${expected}&region=north` },
        { query_params: { format: expected } },
      ];
      for (const overrides of variants) {
        const upstreamProtocol = upstreamProtocolFor(
          resolved,
          "responses",
          "fixture",
          stream,
          overrides.path_override,
          overrides.query_params,
        );
        const { payload } = prepareProviderPayload({
          resolved,
          merged: mergeOverridesForResolved(resolved, "fixture", overrides),
          operation: "responses",
          upstreamProtocol,
          upstreamModel: "fixture",
          clientBody: { input: "hello" },
          isStream: stream,
        });
        if (expected === "chat") {
          expect(payload.messages).toHaveLength(1);
          expect(payload.input).toBeUndefined();
        } else expect(payload.input).toBe("hello");
      }
    }
  },
);

test.each(["openai_chat", "openai_responses"] as const)(
  "effective query matches the declared destination protocol under the %s base dialect",
  (base_dialect) => {
    const builtin = resolveProviderPlugin("openai", null, null)!;
    if (builtin.kind !== "DECLARATIVE") throw new Error("Expected declarative fixture");
    const resolved = {
      ...builtin,
      config: {
        ...builtin.config,
        base_dialect,
        endpoints: {
          chat: { path: "/invoke?format=chat", protocol: "chat" as const },
          responses: { path: "/invoke?format=responses", protocol: "responses" as const },
        },
      },
    };
    for (const stream of [false, true]) {
      for (const source of ["chat", "responses"] as const) {
        for (const destination of ["chat", "responses"] as const) {
          expect(
            upstreamProtocolFor(resolved, source, "fixture", stream, undefined, {
              format: destination,
              region: "north",
            }),
          ).toBe(destination);
        }
      }
      expect(
        upstreamProtocolFor(resolved, "responses", "fixture", stream, undefined, {
          format: "unlisted",
        }),
      ).toBe("responses");
    }
  },
);

test.each([
  ["gemini", "/v1beta"],
  ["vertex", "/v1/projects/project/locations/global/publishers/google"],
] as const)(
  "symptom: %s duplicates the models segment when the model is a resource name",
  (provider, prefix) => {
    const resolved = resolveProviderPlugin(provider, null, null)!;
    if (resolved.kind !== "DECLARATIVE") throw new Error("Expected a declarative provider");
    for (const model of ["gemini-2.5-pro", "gemini-3-flash-preview", "private-deployment"]) {
      for (const isStream of [false, true]) {
        const endpoint = (upstreamModel: string, pathOverride?: string) =>
          renderEndpointUrl({
            config: resolved.config,
            baseUrl: "https://provider.example.test" + (provider === "vertex" ? prefix : ""),
            upstreamModel,
            operation: "gemini",
            isStream,
            ...(pathOverride && { pathOverride }),
          });
        for (const value of [model, "models/" + model]) {
          const url = endpoint(value);
          expect(url.pathname, value).toBe(
            prefix +
              "/models/" +
              model +
              (isStream ? ":streamGenerateContent" : ":generateContent"),
          );
          expect(url.searchParams.get("alt")).toBe(isStream ? "sse" : null);
        }
        expect(
          endpoint("models/" + model, "/deployments/${encoded_model}/invoke").pathname,
        ).toEndWith("/deployments/models%2F" + model + "/invoke");
      }
    }
  },
);
