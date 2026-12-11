import type { ProviderAdapterOverrides } from "@gateway/ai";

export type BillingAccountRoutingPreferences = {
  default_provider_sort?: "default" | "price" | "latency" | "throughput" | undefined;
  allowed_providers?: string[] | undefined;
  ignored_providers?: string[] | undefined;
  fallback_models?: string[] | undefined;
  context_window_fallbacks?: Record<string, string[]> | undefined;
  content_policy_fallbacks?: Record<string, string[]> | undefined;
  zdr_only?: boolean | undefined;
};

export type SpendLimitWindow = "LIFETIME" | "DAILY" | "MONTHLY";

export type AdapterOverrides = ProviderAdapterOverrides & {
  tokenizer?: { plugin_id: string; mode: "shadow" | "billing" };
  reconciliation_evidence_required?: boolean;
  reconciliation_response_id_header?: string;
  reconciliation_response_id_path?: string;
};
