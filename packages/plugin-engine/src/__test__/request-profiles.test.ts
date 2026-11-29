import { expect, test } from "bun:test";
import type { Protocol } from "@gateway/kernel";
import type { AdapterOverrides } from "@gateway/ledger";
import {
  mergeOverridesForResolved,
  prepareProviderPayload,
  resolveProviderPlugin,
  upstreamProtocolFor,
} from "../index.ts";

const conversation = { messages: [{ role: "user", content: "Solve it" }] };
const loss = expect.objectContaining({ status: 422, code: "conversion_loss" });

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

test.each([
  ["openai_chat", "/v1/chat/completions?client=/responses", undefined, undefined, "chat"],
  ["openai_chat", "/v1/chat/./completions?api-version=1", undefined, undefined, "chat"],
  ["openai_chat", "/v1/responses?client=/chat/completions", undefined, undefined, "responses"],
  ["openai_responses", "/v1/responses", undefined, "/v1/chat/completions", "chat"],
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

test("symptom: a valid custom Responses path is rejected when an unused Chat template cannot render", () => {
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
  expect(upstreamProtocolFor(resolved, "responses", "deployment..v2", false)).toBe("responses");
});
