import { MAX_COMPLETION_TO_MAX_TOKENS_TRANSFORMS, type ProviderPresetDefinition } from "./types.ts";

export const openrouterPreset = {
  key: "openrouter",
  display_name: "OpenRouter",
  category: "inference_cloud",
  version: "1.0.0",
  description: "OpenRouter unified aggregator provider.",
  default_base_url: "https://openrouter.ai",
  config: {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    stream_framing: "sse",
    auth: { scheme: "bearer" },
    include_stream_usage_option: true,
    reasoning_field: "reasoning",
    endpoints: {
      chat: { path: "/api/v1/chat/completions" },
      embeddings: { path: "/api/v1/embeddings" },
      completions: { path: "/api/v1/completions" },
      default: { path: "/api/v1/chat/completions" },
    },
  },
} satisfies ProviderPresetDefinition;

export const groqPreset = {
  key: "groq",
  display_name: "Groq Cloud",
  category: "inference_cloud",
  version: "1.0.0",
  description: "Groq ultra-low-latency LPU inference provider for chat and audio.",
  default_base_url: "https://api.groq.com",
  config: {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    stream_framing: "sse",
    auth: { scheme: "bearer" },
    include_stream_usage_option: true,
    reasoning_field: "reasoning",
    endpoints: {
      chat: { path: "/openai/v1/chat/completions" },
      speech: { path: "/openai/v1/audio/speech" },
      transcription: { path: "/openai/v1/audio/transcriptions" },
      translation: { path: "/openai/v1/audio/translations" },
      default: { path: "/openai/v1/chat/completions" },
    },
  },
} satisfies ProviderPresetDefinition;

export const togetherPreset = {
  key: "together",
  display_name: "Together AI",
  category: "inference_cloud",
  version: "1.0.0",
  description:
    "Together AI open-model inference cloud for chat, completions, embeddings, images, and rerank.",
  default_base_url: "https://api.together.xyz",
  config: {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    stream_framing: "sse",
    auth: { scheme: "bearer" },
    include_stream_usage_option: true,
    reasoning_field: "reasoning",
    request_transforms: MAX_COMPLETION_TO_MAX_TOKENS_TRANSFORMS,
    endpoints: {
      chat: { path: "/v1/chat/completions" },
      completions: { path: "/v1/completions" },
      embeddings: { path: "/v1/embeddings" },
      images: { path: "/v1/images/generations" },
      rerank: { path: "/v1/rerank" },
      default: { path: "/v1/chat/completions" },
    },
  },
} satisfies ProviderPresetDefinition;

export const fireworksPreset = {
  key: "fireworks",
  display_name: "Fireworks AI",
  category: "inference_cloud",
  version: "1.0.0",
  description: "Fireworks AI inference cloud with /inference/v1 OpenAI-compatible endpoints.",
  default_base_url: "https://api.fireworks.ai",
  config: {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    stream_framing: "sse",
    auth: { scheme: "bearer" },
    include_stream_usage_option: true,
    reasoning_field: "reasoning_content",
    request_transforms: MAX_COMPLETION_TO_MAX_TOKENS_TRANSFORMS,
    endpoints: {
      chat: { path: "/inference/v1/chat/completions" },
      completions: { path: "/inference/v1/completions" },
      embeddings: { path: "/inference/v1/embeddings" },
      rerank: { path: "/inference/v1/rerank" },
      default: { path: "/inference/v1/chat/completions" },
    },
  },
} satisfies ProviderPresetDefinition;

export const coherePreset = {
  key: "cohere",
  display_name: "Cohere",
  category: "inference_cloud",
  version: "1.0.0",
  description: "Cohere OpenAI-compatible v1 chat/embeddings and v2 rerank provider.",
  default_base_url: "https://api.cohere.com",
  config: {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    stream_framing: "sse",
    auth: { scheme: "bearer" },
    include_stream_usage_option: true,
    request_transforms: MAX_COMPLETION_TO_MAX_TOKENS_TRANSFORMS,
    endpoints: {
      chat: { path: "/compatibility/v1/chat/completions" },
      embeddings: { path: "/compatibility/v1/embeddings" },
      rerank: { path: "/v2/rerank" },
      default: { path: "/compatibility/v1/chat/completions" },
    },
  },
} satisfies ProviderPresetDefinition;

export const perplexityPreset = {
  key: "perplexity",
  display_name: "Perplexity",
  category: "inference_cloud",
  version: "1.0.0",
  description: "Perplexity Sonar search-grounded chat completions provider.",
  default_base_url: "https://api.perplexity.ai",
  config: {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    stream_framing: "sse",
    auth: { scheme: "bearer" },
    include_stream_usage_option: false,
    request_transforms: MAX_COMPLETION_TO_MAX_TOKENS_TRANSFORMS,
    endpoints: {
      chat: { path: "/chat/completions" },
      default: { path: "/chat/completions" },
    },
  },
} satisfies ProviderPresetDefinition;

export const cerebrasPreset = {
  key: "cerebras",
  display_name: "Cerebras",
  category: "inference_cloud",
  version: "1.0.0",
  description: "Cerebras Wafer-Scale Engine high-speed inference provider.",
  default_base_url: "https://api.cerebras.ai",
  config: {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    stream_framing: "sse",
    auth: { scheme: "bearer" },
    include_stream_usage_option: true,
    reasoning_field: "reasoning",
    endpoints: {
      chat: { path: "/v1/chat/completions" },
      completions: { path: "/v1/completions" },
      default: { path: "/v1/chat/completions" },
    },
  },
} satisfies ProviderPresetDefinition;

export const sambanovaPreset = {
  key: "sambanova",
  display_name: "SambaNova Cloud",
  category: "inference_cloud",
  version: "1.0.0",
  description: "SambaNova Cloud RDU inference provider for chat, embeddings, and audio.",
  default_base_url: "https://api.sambanova.ai",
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
      transcription: { path: "/v1/audio/transcriptions" },
      default: { path: "/v1/chat/completions" },
    },
  },
} satisfies ProviderPresetDefinition;

export const novitaPreset = {
  key: "novita",
  display_name: "Novita AI",
  category: "inference_cloud",
  version: "1.0.0",
  description: "Novita AI serverless GPU inference provider with /v3/openai endpoints.",
  default_base_url: "https://api.novita.ai",
  config: {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    stream_framing: "sse",
    auth: { scheme: "bearer" },
    include_stream_usage_option: true,
    reasoning_field: "reasoning_content",
    request_transforms: MAX_COMPLETION_TO_MAX_TOKENS_TRANSFORMS,
    endpoints: {
      chat: { path: "/v3/openai/chat/completions" },
      completions: { path: "/v3/openai/completions" },
      embeddings: { path: "/v3/openai/embeddings" },
      default: { path: "/v3/openai/chat/completions" },
    },
  },
} satisfies ProviderPresetDefinition;

export const INFERENCE_CLOUD_PRESETS: readonly ProviderPresetDefinition[] = [
  openrouterPreset,
  groqPreset,
  togetherPreset,
  fireworksPreset,
  coherePreset,
  perplexityPreset,
  cerebrasPreset,
  sambanovaPreset,
  novitaPreset,
];
