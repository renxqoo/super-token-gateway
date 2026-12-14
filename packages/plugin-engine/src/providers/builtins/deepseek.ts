import { OPENAI_CHAT_ENDPOINTS } from "./openai-endpoints.ts";
import type { BuiltinProviderDefinition } from "./types.ts";

export const deepseek = {
  name: "deepseek",
  version: "1.6.0",
  description:
    "DeepSeek provider converting max_completion_tokens to max_tokens with cache hit usage mapping and tool-turn reasoning backfill.",
  provider_config: {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    stream_framing: "sse",
    auth: { scheme: "bearer" },
    include_stream_usage_option: true,
    reasoning_field: "reasoning_content",
    text_input_controls: {
      thinking: [null, { type: "disabled" }, { type: "enabled" }],
    },
    backfill_missing_reasoning_on_tool_turns: true,
    messages_compat: {
      envelope_field: "dsh_plugin_packages",
      effort_values: ["low", "high", "max"],
      prefix_reasoning_history: true,
    },
    model_profiles: {
      "deepseek-flash": {
        input_image_tokens: {
          chat: {
            max_tokens_per_image: 1024,
            endpoints: [
              "https://api.deepseek.com/chat/completions",
              "https://api.deepseek.com/v1/chat/completions",
            ],
          },
        },
        reasoning_by_protocol: {
          chat: { kind: "effort", can_disable: true, chat_disable_via: "thinking_disabled" },
        },
        request_aliases: {
          chat: [
            {
              source: "thinking",
              target: "reasoning_effort",
              when: { type: "disabled" },
              value: "none",
            },
          ],
        },
      },
      "deepseek-chat": {
        reasoning_by_protocol: {
          chat: { kind: "effort", can_disable: true, chat_disable_via: "thinking_disabled" },
        },
        request_aliases: {
          chat: [
            {
              source: "thinking",
              target: "reasoning_effort",
              when: { type: "disabled" },
              value: "none",
            },
          ],
        },
      },
      "deepseek-reasoner": {
        reasoning_by_protocol: {
          chat: { kind: "effort", can_disable: false },
        },
      },
    },
    request_transforms: [
      { op: "rename", from: "max_completion_tokens", to: "max_tokens", overwrite: false },
      { op: "drop", path: "max_completion_tokens" },
    ],
    usage_cache_partition: {
      hit_field: "prompt_cache_hit_tokens",
      miss_field: "prompt_cache_miss_tokens",
    },
    endpoints: OPENAI_CHAT_ENDPOINTS,
  },
} satisfies BuiltinProviderDefinition;
