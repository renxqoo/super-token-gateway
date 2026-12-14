export type ChannelFailureStage =
  | "pre_dispatch"
  | "request_prepare"
  | "transport"
  | "http_response"
  | "response_body"
  | "stream_prelude"
  | "stream";

export type ChannelFailureKind =
  | "dns"
  | "tls"
  | "connect"
  | "interrupted"
  | "timeout"
  | "capacity"
  | "supplier_funding"
  | "rate_limit"
  | "auth_error"
  | "quota_depleted"
  | "model_unavailable"
  | "client_error"
  | "retryable"
  | "protocol"
  | "other";

export type RoutingDispatch = "not_sent" | "possible" | "sent";
export type RoutingOutcome =
  "complete" | "failed" | "rate_limited" | "rejected" | "cancelled" | "local";

export type ProviderErrorDetail = { code: string; summary: string };

export function channelFailureKind(code: string): ChannelFailureKind {
  switch (code) {
    case "upstream_dns":
      return "dns";
    case "upstream_tls":
      return "tls";
    case "upstream_connect":
    case "upstream_unreachable":
      return "connect";
    case "transport_interrupted":
    case "stream_interrupted":
      return "interrupted";
    case "upstream_not_dispatched":
    case "upstream_timeout":
      return "timeout";
    case "upstream_capacity":
    case "channel_saturated":
    case "provider_capacity_unavailable":
      return "capacity";
    case "upstream_rate_limited":
      return "rate_limit";
    case "upstream_auth_error":
      return "auth_error";
    case "upstream_client_error":
      return "client_error";
    case "invalid_upstream":
    case "invalid_upstream_usage":
    case "unexpected_trailing_event":
    case "stream_truncated":
    case "empty_stream":
    case "usage_alias_conflict":
    case "conversion_loss":
    case "provider_stream_error":
      return "protocol";
    default:
      return "other";
  }
}

export type TokenizerObservation = {
  plugin_id: string;
  mode: "shadow" | "billing";
  input_tokens?: number;
  output_tokens?: number;
  provider_total_input_tokens?: string;
  scope?: "completed" | "interrupted";
  provider_output_tokens?: string;
  version?: string;
  model_revision?: string;
  template_sha256?: string;
  latency_us?: number;
  input_delta_tokens?: string;
  output_delta_tokens?: string;
  validation?:
    | "match"
    | "mismatch"
    | "candidate"
    | "incomplete_input"
    | "interrupted"
    | "unsupported"
    | "missing_count"
    | "below_floor"
    | "conflict"
    | "unauthorized"
    | "outside_hold"
    | "unpriced"
    | "unverified";
  customer_atoms?: string;
  supplier_atoms?: string;
  customer_currency?: string;
  supplier_currency?: string;
  fallback?:
    | "interrupted"
    | "deadline"
    | "capacity"
    | "plugin_fault"
    | "profile_mismatch"
    | "revision_unavailable";
};
export function preparedOutputLimitSource(
  sent: string,
  requested: string | undefined,
  reserved: number | undefined,
) {
  const matchesReserve = sent === String(reserved);
  if (sent === requested) return matchesReserve ? "request_or_gateway" : "request";
  return matchesReserve ? "gateway" : "provider_adapter";
}
