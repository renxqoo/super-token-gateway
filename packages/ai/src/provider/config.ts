import type { ProviderHealthScope, ProviderRetryKind } from "./resolved.ts";
import type {
  AudioInputFormat,
  AudioInputProtocol,
  Operation,
  Protocol,
  UsageCachePartition,
  UsageDialect,
} from "../values/vocabulary.ts";

export type ParameterPolicy = {
  allowed_parameters?: string[] | undefined;
  blocked_parameters?: string[] | undefined;
  parameter_ranges?:
    Record<string, { minimum?: number | undefined; maximum?: number | undefined }> | undefined;
  parameter_values?: Record<string, string[]> | undefined;
};

export type ReasoningProfile =
  | { kind: "unsupported" }
  | ({ adaptive_by_default?: boolean | undefined } & (
      | {
          kind: "effort";
          values?: string[] | undefined;
          adaptive?: boolean | undefined;
          can_disable?: boolean | undefined;
          chat_disable_via?: "thinking_disabled" | undefined;
        }
      | { kind: "level"; values: string[] }
      | {
          kind: "budget";
          minimum: number;
          can_disable: boolean;
          budgets?: Record<string, number> | undefined;
        }
    ));

type AliasValue = string | boolean | null;

export type RequestParameterAlias = { source: string; target: string } & (
  | { when?: undefined; value?: undefined }
  | { when: AliasValue | Record<string, AliasValue>; value: AliasValue }
);

export type ProviderModelProfile = {
  input_audio_formats?: Partial<Record<AudioInputProtocol, AudioInputFormat[]>> | undefined;
  reasoning?: ReasoningProfile | undefined;
  reasoning_by_protocol?: Partial<Record<Protocol, ReasoningProfile>> | undefined;
  request_aliases?: Partial<Record<Protocol, RequestParameterAlias[]>> | undefined;
  parameters?: Partial<Record<Protocol, ParameterPolicy>> | undefined;
  conditional_parameters?: Partial<Record<Protocol, ConditionalParameterPolicy[]>> | undefined;
};

export type ConditionalParameterPolicy = {
  path: string;
  values: string[];
  policy: ParameterPolicy;
};

type RequestParameterPolicy = Omit<ParameterPolicy, "parameter_values">;

export type RequestPolicy = RequestParameterPolicy & {
  conversion_mode?: "strict" | "compat" | undefined;
  upstream?: Partial<Record<Protocol, ParameterPolicy>> | undefined;
};

export type WireDialect =
  "openai_chat" | "openai_responses" | "anthropic_messages" | "gemini" | "passthrough";

export type StreamFraming = "sse" | "bedrock_eventstream";

export type AuthSchemeConfig =
  | { scheme: "none" }
  | { scheme: "bearer" }
  | { scheme: "header"; header_name: string; prefix?: string }
  | { scheme: "query"; param_name: string }
  | { scheme: "azure_key"; default_api_version?: string }
  | { scheme: "aws_sigv4"; service: string }
  | { scheme: "gcp_vertex_oauth" }
  | {
      scheme: "hmac_sha256";
      signature_header: string;
      timestamp_header: string;
      key_id_header?: string;
      signature_prefix?: string;
      encoding?: "hex" | "base64";
    };

export type BodyTransformRule =
  | { op: "rename"; from: string; to: string; overwrite?: boolean }
  | { op: "drop"; path: string }
  | { op: "set_default"; path: string; value: unknown }
  | { op: "force_set"; path: string; value: unknown }
  | { op: "clamp"; path: string; min?: number; max?: number }
  | { op: "move_to"; from: string; to: string; overwrite?: boolean }
  | { op: "delete_if_equals"; path: string; value: unknown };

export type ProviderRequestRule = {
  match: {
    operation?: Operation | undefined;
    upstream_model?: string | undefined;
    fields?: Record<string, string | number | boolean | null> | undefined;
  };
  headers?: Record<string, string> | undefined;
  body_transforms?: BodyTransformRule[] | undefined;
};

export type ProviderTokenCount = {
  path: string;
  input_tokens_path: string;
  request_transforms?: BodyTransformRule[] | undefined;
  timeout_ms?: number | undefined;
};

export type ProviderTokenCountConfig = Partial<Record<Protocol, ProviderTokenCount | null>>;

export type ResponseTransformRule =
  | { op: "rename"; from: string; to: string; overwrite?: boolean }
  | { op: "drop"; path: string }
  | { op: "set_default"; path: string; value: unknown };

export type ErrorMatchRule = {
  when_http_status?: number[];
  path: string;
  equals?: string | number | boolean;
  not_equals?: string | number | boolean;
  in?: (string | number)[];
  regex?: string;
  retry_kind: ProviderRetryKind;
  health_scope?: ProviderHealthScope;
  execution?: "NOT_EXECUTED";
  http_status?: number;
  message_path?: string;
  retry_after_path?: string;
};

export type ProviderErrorDiagnostics = {
  code_path?: string;
  code_header?: string;
  request_id_header?: string;
  summaries?: Record<string, string>;
};

export type UsageAliasTarget =
  | "input_tokens"
  | "output_tokens"
  | "cached_input_tokens"
  | "cache_write_tokens"
  | "cache_write_5m_tokens"
  | "cache_write_1h_tokens"
  | "reasoning_tokens"
  | "requests"
  | "images"
  | "audio_ms"
  | "audio_seconds"
  | "video_ms"
  | "video_seconds"
  | "music_ms"
  | "characters"
  | "web_search_calls"
  | "code_interpreter_sessions"
  | "file_search_calls"
  | "search_units"
  | "pages"
  | "image_input_tokens"
  | "image_output_tokens"
  | "audio_input_tokens"
  | "audio_output_tokens"
  | "video_input_tokens";

export type UsageAliasRule = {
  target: UsageAliasTarget;
  source_path: string;
};

export type EndpointTemplate = {
  path: string;
  protocol?: Protocol;
  stream_path?: string;
  stream_protocol?: Protocol;
  query?: Record<string, string>;
  stream_query?: Record<string, string>;
};

export type AsyncTaskProviderConfig = {
  query_path: string;
  query_param?: string;
  task_id_path?: string;
  status_path?: string;
  succeeded_values?: string[];
  failed_values?: string[];
  error_code_path?: string;
  error_message_path?: string;
  refundable_system_error_codes?: (string | number)[];
  non_refundable_error_codes?: (string | number)[];
  billed_indicator_path?: string;
};

export function supportsProviderTaskQuery(
  config: ProviderPluginConfig | null | undefined,
): boolean {
  const query = config?.async_task_config;
  if (!query || query.query_path.includes("#")) return false;
  if (config.auth.scheme === "query") {
    const name = config.auth.param_name;
    if (query.query_param === name) return false;
    const searchIndex = query.query_path.indexOf("?");
    if (
      searchIndex !== -1 &&
      new URLSearchParams(query.query_path.slice(searchIndex + 1))
        .getAll(name)
        .some((value) => value.includes("${task_id}"))
    )
      return false;
  }
  return Boolean(query.query_param || query.query_path.includes("${task_id}"));
}

export type MediaStreamTerminalRule =
  { event: string } | { path: string; equals: string | number | boolean };

type MediaStreamImageRule = { event: string; data_path?: string };

export type TextInputControls = Record<
  string,
  | "boolean"
  | "nonnegative_integer"
  | readonly (Readonly<Record<string, string | boolean | null>> | null)[]
>;

export type DeclarativeProviderConfig = {
  base_dialect: WireDialect;
  usage_dialect: UsageDialect;
  stream_framing?: StreamFraming;
  auth: AuthSchemeConfig;
  endpoints: Partial<Record<Operation, EndpointTemplate>> & { default?: EndpointTemplate };
  extra_headers?: Record<string, string>;
  model_field?: string | null;
  stream_field?: string | null;
  include_stream_usage_option?: boolean;
  request_transforms?: BodyTransformRule[];
  request_rules?: ProviderRequestRule[];
  token_count?: ProviderTokenCountConfig;
  pricing_attribute_paths?: Record<string, string>;
  text_input_controls?: TextInputControls;
  model_profiles?: Record<string, ProviderModelProfile>;
  response_transforms?: ResponseTransformRule[];
  error_rules?: ErrorMatchRule[];
  error_diagnostics?: ProviderErrorDiagnostics;
  usage_aliases?: UsageAliasRule[];
  usage_cache_partition?: UsageCachePartition;
  media_stream_terminal?: MediaStreamTerminalRule;
  media_stream_image?: MediaStreamImageRule;
  reasoning_field?: string;
  backfill_missing_reasoning_on_tool_turns?: boolean;
  strip_custom_tool_type?: boolean;
  media_dialect?: "minimax";
  async_task_config?: AsyncTaskProviderConfig;
};

export type WasmProviderConfig = {
  base_dialect: WireDialect;
  usage_dialect: UsageDialect;
  stream_framing?: StreamFraming;
  auth: AuthSchemeConfig;
  extra_headers?: Record<string, string>;
  error_diagnostics?: ProviderErrorDiagnostics;
  hooks: ("adapt_request" | "adapt_response" | "adapt_stream_event")[];
  request_input?: "client";
  model_profiles?: Record<string, ProviderModelProfile>;
  async_task_config?: AsyncTaskProviderConfig;
  grants?: "extract_usage"[];
  fuel_budget?: number;
  max_memory_bytes?: number;
  failure_policy?: "FAIL_CLOSED";
};

export type ProviderPluginConfig = DeclarativeProviderConfig | WasmProviderConfig;

export type ProviderAdapterOverrides = {
  extra_headers?: Record<string, string>;
  query_params?: Record<string, string>;
  path_override?: string | Pick<EndpointTemplate, "path" | "stream_path">;
  upstream_protocol?: Protocol | { protocol: Protocol; declarative_base_dialects: WireDialect[] };
  request_transforms?: BodyTransformRule[];
  request_rules?: ProviderRequestRule[];
  token_count?: ProviderTokenCountConfig;
  pricing_attribute_paths?: Record<string, string>;
  text_input_controls?: TextInputControls;
  model_profile?: ProviderModelProfile;
  response_transforms?: ResponseTransformRule[];
  error_rules?: ErrorMatchRule[];
  error_diagnostics?: ProviderErrorDiagnostics;
  usage_aliases?: UsageAliasRule[];
  usage_cache_partition?: UsageCachePartition;
  media_stream_terminal?: MediaStreamTerminalRule;
  media_stream_image?: MediaStreamImageRule;
  backfill_missing_reasoning_on_tool_turns?: boolean;
  strip_custom_tool_type?: boolean;
  media_dialect?: "minimax";
};
