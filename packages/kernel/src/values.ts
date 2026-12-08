import type { Dimension } from "@gateway/ai/values";

export type AdaptiveRoutingOperation = "chat" | "responses" | "messages" | "gemini";
export type AdaptiveRoutingPresetId =
  "agent_cache_shield" | "strict_margin" | "vip_availability" | "observe_pilot";
export type AdaptiveRoutingPresetAlias =
  AdaptiveRoutingPresetId | "balanced" | "profit_first" | "sla_first";
export type MarginGuardMode = "no_loss" | "budgeted_subsidy" | "availability_first";
export type MarginGuardGroupOverride = {
  mode: MarginGuardMode;
  max_loss_bps?: number | undefined;
  max_loss_per_request_atoms?: string | undefined;
  max_loss_per_hour_atoms?: string | undefined;
};
export type MarginGuardPolicy = {
  default_mode: MarginGuardMode;
  currency?: string | undefined;
  max_loss_bps?: number | undefined;
  max_loss_per_request_atoms?: string | undefined;
  max_loss_per_hour_atoms?: string | undefined;
  customer_group_overrides?: Record<string, MarginGuardGroupOverride> | undefined;
};
export type AdaptiveRoutingPolicy = {
  operations: [AdaptiveRoutingOperation, ...AdaptiveRoutingOperation[]];
  mode: "observe" | "active";
  execution_policy: "route" | "protected";
  first_content_target_ms: number;
  cache_affinity_min_tokens?: number | undefined;
  supplier_reserve_limit?: { currency: string; atoms: string } | undefined;
  margin_guard?: MarginGuardPolicy | undefined;
  context_window_fallbacks?: string[] | undefined;
  content_policy_fallbacks?: string[] | undefined;
};
export type AdaptiveRoutingSetting = AdaptiveRoutingPolicy | false | null;
export interface Pricing {
  currency: string;
  rates: Partial<Record<Dimension, { numerator: string; denominator: string }>>;
}
export interface BillingQuote {
  currency: string;
  amount_atoms: string;
  input_characters: string;
  prices: Record<string, string>;
}
