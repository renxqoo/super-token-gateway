import type { ProviderModelProfile } from "@gateway/kernel";
import type { BuiltinProviderDefinition } from "./types.ts";

const claude46: ProviderModelProfile = {
  reasoning: { kind: "effort", adaptive: true, values: ["none", "low", "medium", "high", "max"] },
};

const anthropicModelProfiles: Readonly<Record<string, ProviderModelProfile>> = {
  "claude-sonnet-4-6": claude46,
  "claude-opus-4-6": claude46,
  "claude-opus-5-5": {
    reasoning: { kind: "effort", values: ["low", "medium", "high", "xhigh", "max"] },
    parameters: {
      messages: {
        blocked_parameters: ["temperature", "top_p", "top_k"],
        parameter_values: { "tool_choice.type": ["auto", "none"], "thinking.type": ["adaptive"] },
      },
    },
  },
};

export const anthropic = {
  name: "anthropic",
  version: "1.1.0",
  description: "Anthropic Messages API provider with anthropic-version header.",
  provider_config: {
    base_dialect: "anthropic_messages",
    usage_dialect: "anthropic",
    model_profiles: anthropicModelProfiles,
    stream_framing: "sse",
    auth: { scheme: "header", header_name: "x-api-key" },
    extra_headers: { "anthropic-version": "2023-06-01" },
    endpoints: {
      messages: { path: "/v1/messages" },
      chat: { path: "/v1/messages" },
      responses: { path: "/v1/messages" },
      gemini: { path: "/v1/messages" },
      default: { path: "/v1/messages" },
    },
  },
} satisfies BuiltinProviderDefinition;
