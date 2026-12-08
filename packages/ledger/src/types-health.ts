export type RouteRetryPolicy = {
  max_attempts?: number;
  retry_on_ambiguous?: boolean;
  attempt_timeout_ms?: number;
  connect_timeout_ms?: number;
  first_content_timeout_ms?: number;
  stream_idle_timeout_ms?: number;
  total_first_content_budget_ms?: number;
  allow_final_attempt_no_abort?: boolean;
  ambiguous_retry_max_input_tokens?: number;
  ambiguous_retry_max_cost_atoms?: string;
  cache_429_in_place_retry?: {
    enabled?: boolean;
    min_input_tokens?: number;
    max_wait_ms?: number;
  };
};

export type ChannelRuntimeOverrideMode = "NORMAL" | "DRAINED" | "DEWEIGHTED";

export type ChannelRuntimeOverrideRecord = {
  channel_id: string;
  mode: ChannelRuntimeOverrideMode;
  weight_factor: number;
  reason: string | null;
  expires_at: string | null;
  updated_by: string | null;
  updated_at: string;
};
