import {
  MAX_COMPLETION_TO_MAX_TOKENS_TRANSFORMS,
  OPENAI_CHAT_ENDPOINTS,
  type ProviderPresetDefinition,
} from "./types.ts";

export const deepseekPreset = {
  key: "deepseek",
  display_name: "DeepSeek",
  category: "china_frontier",
  version: "1.6.0",
  description:
    "DeepSeek provider converting max_completion_tokens to max_tokens with cache hit usage mapping and tool-turn reasoning backfill.",
  default_base_url: "https://api.deepseek.com",
  config: {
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
    request_transforms: MAX_COMPLETION_TO_MAX_TOKENS_TRANSFORMS,
    usage_cache_partition: {
      hit_field: "prompt_cache_hit_tokens",
      miss_field: "prompt_cache_miss_tokens",
    },
    endpoints: OPENAI_CHAT_ENDPOINTS,
  },
} satisfies ProviderPresetDefinition;

export const qwenPreset = {
  key: "qwen",
  display_name: "Alibaba DashScope (Qwen)",
  category: "china_frontier",
  version: "1.1.0",
  description: "Alibaba Cloud DashScope Qwen OpenAI-compatible provider.",
  default_base_url: "https://dashscope.aliyuncs.com",
  config: {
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
    request_transforms: MAX_COMPLETION_TO_MAX_TOKENS_TRANSFORMS,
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
} satisfies ProviderPresetDefinition;

export const zhipuPreset = {
  key: "zhipu",
  display_name: "Zhipu AI (GLM)",
  category: "china_frontier",
  version: "1.0.0",
  description:
    "Zhipu AI (GLM) OpenAI-compatible provider with temperature bounds and error mapping.",
  default_base_url: "https://open.bigmodel.cn",
  config: {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    stream_framing: "sse",
    auth: { scheme: "bearer" },
    include_stream_usage_option: false,
    request_transforms: [
      ...MAX_COMPLETION_TO_MAX_TOKENS_TRANSFORMS,
      { op: "clamp", path: "temperature", min: 0.01, max: 0.99 },
    ],
    error_rules: [
      {
        when_http_status: [200],
        path: "error.code",
        in: ["1302", "1303", "1305"],
        retry_kind: "rate_limit",
        message_path: "error.message",
      },
      {
        when_http_status: [200],
        path: "error.code",
        in: ["1001", "1002", "1003", "1004", "1113"],
        retry_kind: "auth_error",
        message_path: "error.message",
      },
    ],
    endpoints: {
      chat: { path: "/api/paas/v4/chat/completions" },
      embeddings: { path: "/api/paas/v4/embeddings" },
      default: { path: "/api/paas/v4/chat/completions" },
    },
  },
} satisfies ProviderPresetDefinition;

export const moonshotPreset = {
  key: "moonshot",
  display_name: "Moonshot AI (Kimi)",
  category: "china_frontier",
  version: "1.0.0",
  description: "Moonshot AI (Kimi) OpenAI-compatible provider with temperature clamp.",
  default_base_url: "https://api.moonshot.cn",
  config: {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    stream_framing: "sse",
    auth: { scheme: "bearer" },
    include_stream_usage_option: true,
    request_transforms: [
      ...MAX_COMPLETION_TO_MAX_TOKENS_TRANSFORMS,
      { op: "clamp", path: "temperature", min: 0, max: 1 },
    ],
    endpoints: OPENAI_CHAT_ENDPOINTS,
  },
} satisfies ProviderPresetDefinition;

export const minimaxPreset = {
  key: "minimax",
  display_name: "MiniMax",
  category: "china_frontier",
  version: "1.2.0",
  description: "MiniMax chatcompletion_v2 provider with base_resp.status_code error detection.",
  default_base_url: "https://api.minimax.chat",
  config: {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    stream_framing: "sse",
    auth: { scheme: "bearer" },
    include_stream_usage_option: false,
    reasoning_field: "reasoning_content",
    request_transforms: [
      ...MAX_COMPLETION_TO_MAX_TOKENS_TRANSFORMS,
      { op: "clamp", path: "temperature", min: 0.01, max: 1 },
    ],
    error_diagnostics: {
      code_path: "base_resp.status_code",
      ok_values: [0, "0"],
    },
    error_rules: [
      {
        when_http_status: [200],
        path: "base_resp.status_code",
        equals: 1002,
        retry_kind: "rate_limit",
        message_path: "base_resp.status_msg",
      },
      {
        when_http_status: [200],
        path: "base_resp.status_code",
        in: [1004, 1008],
        retry_kind: "auth_error",
        message_path: "base_resp.status_msg",
      },
      {
        when_http_status: [200],
        path: "base_resp.status_code",
        in: [1000, 1001, 2013],
        retry_kind: "retryable",
        message_path: "base_resp.status_msg",
      },
    ],
    endpoints: {
      chat: { path: "/v1/text/chatcompletion_v2" },
      embeddings: { path: "/v1/embeddings" },
      default: { path: "/v1/text/chatcompletion_v2" },
    },
  },
} satisfies ProviderPresetDefinition;

export const volcenginePreset = {
  key: "volcengine",
  display_name: "Volcengine Ark (Doubao)",
  category: "china_frontier",
  version: "1.0.0",
  description: "Volcengine Ark (Doubao) OpenAI-compatible provider.",
  default_base_url: "https://ark.cn-beijing.volces.com",
  config: {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    stream_framing: "sse",
    auth: { scheme: "bearer" },
    include_stream_usage_option: true,
    reasoning_field: "reasoning_content",
    request_transforms: MAX_COMPLETION_TO_MAX_TOKENS_TRANSFORMS,
    endpoints: {
      chat: { path: "/api/v3/chat/completions" },
      embeddings: { path: "/api/v3/embeddings" },
      default: { path: "/api/v3/chat/completions" },
    },
  },
} satisfies ProviderPresetDefinition;

export const siliconflowPreset = {
  key: "siliconflow",
  display_name: "SiliconFlow",
  category: "china_frontier",
  version: "1.0.0",
  description:
    "SiliconFlow OpenAI-compatible inference provider for chat, embeddings, images, and rerank.",
  default_base_url: "https://api.siliconflow.cn",
  config: {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    stream_framing: "sse",
    auth: { scheme: "bearer" },
    include_stream_usage_option: true,
    reasoning_field: "reasoning_content",
    request_transforms: MAX_COMPLETION_TO_MAX_TOKENS_TRANSFORMS,
    endpoints: {
      chat: { path: "/v1/chat/completions" },
      embeddings: { path: "/v1/embeddings" },
      images: { path: "/v1/images/generations" },
      rerank: { path: "/v1/rerank" },
      default: { path: "/v1/chat/completions" },
    },
  },
} satisfies ProviderPresetDefinition;

export const baichuanPreset = {
  key: "baichuan",
  display_name: "Baichuan AI",
  category: "china_frontier",
  version: "1.0.0",
  description: "Baichuan OpenAI-compatible chat and embeddings provider.",
  default_base_url: "https://api.baichuan-ai.com",
  config: {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    stream_framing: "sse",
    auth: { scheme: "bearer" },
    include_stream_usage_option: false,
    request_transforms: [
      ...MAX_COMPLETION_TO_MAX_TOKENS_TRANSFORMS,
      { op: "clamp", path: "temperature", min: 0, max: 1 },
    ],
    endpoints: {
      chat: { path: "/v1/chat/completions" },
      embeddings: { path: "/v1/embeddings" },
      default: { path: "/v1/chat/completions" },
    },
  },
} satisfies ProviderPresetDefinition;

export const stepfunPreset = {
  key: "stepfun",
  display_name: "StepFun",
  category: "china_frontier",
  version: "1.0.0",
  description: "StepFun OpenAI-compatible provider supporting chat, vision, images, and audio.",
  default_base_url: "https://api.stepfun.com",
  config: {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    stream_framing: "sse",
    auth: { scheme: "bearer" },
    include_stream_usage_option: true,
    reasoning_field: "reasoning_content",
    request_transforms: MAX_COMPLETION_TO_MAX_TOKENS_TRANSFORMS,
    endpoints: {
      chat: { path: "/v1/chat/completions" },
      images: { path: "/v1/images/generations" },
      speech: { path: "/v1/audio/speech" },
      transcription: { path: "/v1/audio/transcriptions" },
      default: { path: "/v1/chat/completions" },
    },
  },
} satisfies ProviderPresetDefinition;

export const CHINA_FRONTIER_PRESETS: readonly ProviderPresetDefinition[] = [
  deepseekPreset,
  qwenPreset,
  zhipuPreset,
  moonshotPreset,
  minimaxPreset,
  volcenginePreset,
  siliconflowPreset,
  baichuanPreset,
  stepfunPreset,
];
