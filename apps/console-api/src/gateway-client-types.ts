import type { AdaptiveRoutingSetting, Pricing, PricingSpec } from "@gateway/kernel";
import type { GatewayRoleTokens } from "./config.ts";

export type GatewayInternalRole = "catalog" | "security" | "finance" | "auditor" | "ops" | "events";

export type GatewayClientOptions = {
  baseUrl: string;
  tokens: GatewayRoleTokens;
  fetchImpl?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  timeoutMs?: number;
};

export type GatewayUpstreamAccountView = {
  id: string;
  name: string;
  state: "ACTIVE" | "DISABLED" | "RECONCILE_REQUIRED";
  revision: string;
  source_revision: number;
};

export type GatewayPriceVersionView = {
  id: string;
  side: "CUSTOMER" | "SUPPLIER";
  currency: string;
  basis: "PROVIDER_USAGE" | "REQUEST_COMPLETION" | "INPUT_CHARACTERS";
  rates: Pricing["rates"];
  ceilings: Record<string, string>;
  pricing_spec?: PricingSpec | null;
  source_digest: string;
};

export type GatewayRoutingPreferences = {
  default_provider_sort?: "default" | "price" | "latency" | "throughput";
  allowed_providers?: string[];
  ignored_providers?: string[];
  fallback_models?: string[];
  context_window_fallbacks?: Record<string, string[]>;
  content_policy_fallbacks?: Record<string, string[]>;
  zdr_only?: boolean;
};

export type GatewayUpsertBillingAccountInput = {
  id: string;
  external_ref?: string | null;
  routing_preferences?: GatewayRoutingPreferences;
  name: string;
  currency: string;
  rpm: number;
  tpm: number;
  concurrency: number;
  enabled: boolean;
  source_revision?: number;
};

export type GatewayUpsertApiKeyInput = {
  id: string;
  billing_account_id: string;
  rotated_from_key_id?: string;
  enterprise_member_id?: string;
  raw_key?: string;
  name: string;
  role: "ADMIN" | "BILLING" | "INVOKER" | "VIEWER";
  allowed_cidrs: string[];
  models: string[];
  operations: string[];
  rpm?: number | null;
  tpm?: number | null;
  tags?: string[];
  enabled: boolean;
  expires_at: string | null;
  spend_limit_atoms: string | null;
  spend_limit_window: "LIFETIME" | "DAILY" | "MONTHLY";
  source_revision?: number;
};

export type GatewayCreatePriceInput = {
  id?: string;
  side: "CUSTOMER" | "SUPPLIER";
  currency: string;
  basis: "PROVIDER_USAGE" | "REQUEST_COMPLETION" | "INPUT_CHARACTERS";
  rates: Pricing["rates"];
  ceilings: Record<string, string>;
  pricing_spec?: PricingSpec | null;
};

export type GatewayUpsertModelInput = {
  name: string;
  creation_id?: string;
  operations: string[];
  routing_strategy: "WEIGHTED" | "ROUND_ROBIN" | "LEAST_LATENCY";
  adaptive_routing?: AdaptiveRoutingSetting;
  max_output_tokens: number;
  context_length?: number | null;
  enabled: boolean;
  source_revision?: number;
  expected_source_revision?: number;
};
