import type { Dimension, Usage } from "@gateway/ai/values";

export type AdaptiveRoutingOperation = "chat" | "responses" | "messages" | "gemini";
export type AdaptiveRoutingPresetId =
  "agent_cache_shield" | "strict_margin" | "vip_availability" | "observe_pilot";
export type AdaptiveRoutingPresetAlias =
  AdaptiveRoutingPresetId | "balanced" | "profit_first" | "sla_first";
export type AdaptiveRoutingProfile =
  "balanced" | "cost_first" | "experience_first" | "availability_first";
export type FallbackMarginMode = "no_loss" | "budgeted_subsidy" | "availability_first";
export type FallbackMarginGroupOverride = {
  mode: FallbackMarginMode;
  max_loss_bps?: number | undefined;
  max_loss_per_request_atoms?: string | undefined;
  max_loss_per_hour_atoms?: string | undefined;
};
export type FallbackMarginPolicy = {
  default_mode: FallbackMarginMode;
  currency?: string | undefined;
  max_loss_bps?: number | undefined;
  max_loss_per_request_atoms?: string | undefined;
  max_loss_per_hour_atoms?: string | undefined;
  customer_group_overrides?: Record<string, FallbackMarginGroupOverride> | undefined;
};
export type AdaptiveRoutingPolicy = {
  operations: [AdaptiveRoutingOperation, ...AdaptiveRoutingOperation[]];
  mode: "observe" | "active";
  execution_policy: "route" | "protected";
  first_content_target_ms: number;
  profile?: AdaptiveRoutingProfile | undefined;
  exploration_rate?: number | undefined;
  slow_start_window_ms?: number | undefined;
  cache_affinity_min_tokens?: number | undefined;
  supplier_reserve_limit?: { currency: string; atoms: string } | undefined;
  fallback_margin_policy?: FallbackMarginPolicy | undefined;
  context_window_fallbacks?: string[] | undefined;
  content_policy_fallbacks?: string[] | undefined;
};
export type AdaptiveRoutingSetting = AdaptiveRoutingPolicy | false | null;
export interface Pricing {
  currency: string;
  rates: Partial<Record<Dimension, { numerator: string; denominator: string }>>;
}
export interface ReservationQuote {
  currency: string;
  amount_atoms: string;
  worst_case_usage: Usage;
  text_input_source?: "wire" | "ceiling" | "tokenizer";
}

export interface BillingQuote extends ReservationQuote {
  input_characters: string;
  prices: Record<string, string>;
}
