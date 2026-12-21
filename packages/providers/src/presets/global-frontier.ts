import type { ProviderModelProfile } from "@gateway/ai";
import {
  MAX_COMPLETION_TO_MAX_TOKENS_TRANSFORMS,
  OPENAI_STANDARD_ENDPOINTS,
  geminiModelProfiles,
  type ProviderPresetDefinition,
} from "./types.ts";

const activeReasoningEfforts = ["low", "medium", "high", "xhigh"];
const samplingWithReasoning = {
  blocked_parameters: ["temperature", "top_p", "logprobs", "top_logprobs"],
};
const gpt52: ProviderModelProfile = {
  reasoning: { kind: "effort", values: ["none", ...activeReasoningEfforts] },
  conditional_parameters: {
    chat: [
      { path: "reasoning_effort", values: activeReasoningEfforts, policy: samplingWithReasoning },
    ],
    responses: [
      { path: "reasoning.effort", values: activeReasoningEfforts, policy: samplingWithReasoning },
    ],
  },
};
const o3: ProviderModelProfile = {
  reasoning: { kind: "effort", values: ["low", "medium", "high"] },
};
const gpt41: ProviderModelProfile = { reasoning: { kind: "unsupported" } };

const openaiModelProfiles: Record<string, ProviderModelProfile> = {
  "gpt-5.2": gpt52,
  "gpt-5.2-2025-12-11": gpt52,
  o3,
  "o3-2025-04-16": o3,
  "gpt-4.1": gpt41,
  "gpt-4.1-2025-04-14": gpt41,
};

const claude46: ProviderModelProfile = {
  reasoning: { kind: "effort", adaptive: true, values: ["none", "low", "medium", "high", "max"] },
};

const anthropicModelProfiles: Record<string, ProviderModelProfile> = {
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

export const openaiPreset = {
  key: "openai",
  display_name: "OpenAI",
  category: "global_frontier",
  version: "1.1.0",
  description:
    "OpenAI official API provider supporting Chat, Responses, Embeddings, Images, Audio, and Moderations.",
  default_base_url: "https://api.openai.com",
  config: {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    stream_framing: "sse",
    auth: { scheme: "bearer" },
    endpoints: OPENAI_STANDARD_ENDPOINTS,
    include_stream_usage_option: true,
    token_count: {
      responses: {
        path: "/v1/responses/input_tokens",
        input_tokens_path: "input_tokens",
        request_transforms: [{ op: "drop", path: "stream" }],
      },
    },
    model_profiles: openaiModelProfiles,
  },
} satisfies ProviderPresetDefinition;

export const anthropicPreset = {
  key: "anthropic",
  display_name: "Anthropic",
  category: "global_frontier",
  version: "1.1.0",
  description: "Anthropic Messages API provider with anthropic-version header.",
  default_base_url: "https://api.anthropic.com",
  config: {
    base_dialect: "anthropic_messages",
    usage_dialect: "anthropic",
    model_profiles: anthropicModelProfiles,
    stream_framing: "sse",
    auth: { scheme: "header", header_name: "x-api-key" },
    extra_headers: { "anthropic-version": "2023-06-01" },
    token_count: {
      messages: {
        path: "/v1/messages/count_tokens",
        input_tokens_path: "input_tokens",
        request_transforms: [
          { op: "drop", path: "stream" },
          { op: "drop", path: "max_tokens" },
        ],
      },
    },
    endpoints: {
      messages: { path: "/v1/messages" },
      chat: { path: "/v1/messages" },
      responses: { path: "/v1/messages" },
      gemini: { path: "/v1/messages" },
      default: { path: "/v1/messages" },
    },
  },
} satisfies ProviderPresetDefinition;

export const geminiPreset = {
  key: "gemini",
  display_name: "Google Gemini",
  category: "global_frontier",
  version: "1.1.0",
  description: "Google Gemini Developer API provider with URL-bound model and SSE query.",
  default_base_url: "https://generativelanguage.googleapis.com",
  config: {
    base_dialect: "gemini",
    usage_dialect: "gemini",
    stream_framing: "sse",
    auth: { scheme: "header", header_name: "x-goog-api-key" },
    model_field: null,
    stream_field: null,
    model_profiles: geminiModelProfiles,
    token_count: {
      gemini: {
        path: "/v1beta/models/${encoded_model}:countTokens",
        input_tokens_path: "totalTokens",
      },
    },
    endpoints: {
      default: {
        path: "/v1beta/models/${encoded_model}:generateContent",
        stream_path: "/v1beta/models/${encoded_model}:streamGenerateContent",
        stream_query: { alt: "sse" },
      },
    },
  },
} satisfies ProviderPresetDefinition;

export const xaiPreset = {
  key: "xai",
  display_name: "xAI (Grok)",
  category: "global_frontier",
  version: "1.0.0",
  description: "xAI Grok API provider supporting OpenAI Chat, Responses, Embeddings, and Images.",
  default_base_url: "https://api.x.ai",
  config: {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    stream_framing: "sse",
    auth: { scheme: "bearer" },
    include_stream_usage_option: true,
    reasoning_field: "reasoning_content",
    usage_cache_partition: {
      hit_field: "prompt_tokens_details.cached_tokens",
    },
    endpoints: {
      chat: { path: "/v1/chat/completions" },
      responses: { path: "/v1/responses" },
      embeddings: { path: "/v1/embeddings" },
      images: { path: "/v1/images/generations" },
      default: { path: "/v1/chat/completions" },
    },
  },
} satisfies ProviderPresetDefinition;

export const mistralPreset = {
  key: "mistral",
  display_name: "Mistral AI",
  category: "global_frontier",
  version: "1.0.0",
  description: "Mistral AI La Plateforme provider for chat completions and embeddings.",
  default_base_url: "https://api.mistral.ai",
  config: {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    stream_framing: "sse",
    auth: { scheme: "bearer" },
    include_stream_usage_option: false,
    request_transforms: MAX_COMPLETION_TO_MAX_TOKENS_TRANSFORMS,
    endpoints: {
      chat: { path: "/v1/chat/completions" },
      embeddings: { path: "/v1/embeddings" },
      completions: { path: "/v1/fim/completions" },
      default: { path: "/v1/chat/completions" },
    },
  },
} satisfies ProviderPresetDefinition;

export const GLOBAL_FRONTIER_PRESETS: readonly ProviderPresetDefinition[] = [
  openaiPreset,
  anthropicPreset,
  geminiPreset,
  xaiPreset,
  mistralPreset,
];
