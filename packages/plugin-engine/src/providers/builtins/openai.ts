import type { ProviderModelProfile } from "@gateway/kernel";
import { OPENAI_STANDARD_ENDPOINTS } from "./openai-endpoints.ts";
import type { BuiltinProviderDefinition } from "./types.ts";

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

const openaiModelProfiles: Readonly<Record<string, ProviderModelProfile>> = {
  "gpt-5.2": gpt52,
  "gpt-5.2-2025-12-11": gpt52,
  o3,
  "o3-2025-04-16": o3,
  "gpt-4.1": gpt41,
  "gpt-4.1-2025-04-14": gpt41,
};

export const openai = {
  name: "openai",
  version: "1.1.0",
  description:
    "OpenAI official API provider supporting Chat, Responses, Embeddings, Images, Audio, and Moderations.",
  provider_config: {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    stream_framing: "sse",
    auth: { scheme: "bearer" },
    endpoints: OPENAI_STANDARD_ENDPOINTS,
    include_stream_usage_option: true,
    model_profiles: openaiModelProfiles,
  },
} satisfies BuiltinProviderDefinition;
