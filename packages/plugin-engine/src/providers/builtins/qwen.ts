import type { BuiltinProviderDefinition } from "./types.ts";

export const qwen = {
  name: "qwen",
  version: "1.1.0",
  description: "Alibaba Cloud DashScope Qwen OpenAI-compatible provider.",
  provider_config: {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    stream_framing: "sse",
    auth: { scheme: "bearer" },
    include_stream_usage_option: true,
    reasoning_field: "reasoning_content",
    text_input_controls: { enable_thinking: "boolean", thinking_budget: "nonnegative_integer" },
    usage_cache_partition: {
      hit_field: "prompt_tokens_details.cached_tokens",
      writes: {
        total_fields: [
          "prompt_tokens_details.cache_creation_input_tokens",
          "prompt_tokens_details.cache_write_tokens",
        ],
        ttl_5m_field: "prompt_tokens_details.cache_creation.ephemeral_5m_input_tokens",
        ttl_1h_field: "prompt_tokens_details.cache_creation.ephemeral_1h_input_tokens",
      },
    },
    request_transforms: [
      { op: "rename", from: "max_completion_tokens", to: "max_tokens", overwrite: false },
      { op: "drop", path: "max_completion_tokens" },
    ],
    error_rules: [
      {
        when_http_status: [200],
        path: "code",
        in: ["Throttling", "Throttling.RateQuota", "Throttling.AllocationQuota"],
        retry_kind: "rate_limit",
        message_path: "message",
      },
      {
        when_http_status: [200],
        path: "code",
        in: ["InvalidApiKey", "Arrearage"],
        retry_kind: "auth_error",
        message_path: "message",
      },
    ],
    endpoints: {
      chat: { path: "/compatible-mode/v1/chat/completions" },
      embeddings: { path: "/compatible-mode/v1/embeddings" },
      completions: { path: "/compatible-mode/v1/completions" },
      default: { path: "/compatible-mode/v1/chat/completions" },
    },
  },
} satisfies BuiltinProviderDefinition;
