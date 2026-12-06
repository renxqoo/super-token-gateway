import type { Dimension } from "@gateway/ai/values";

export type AdaptiveRoutingPolicy = {
  operations: ["chat"];
  mode: "observe" | "active";
  execution_policy: "route" | "protected";
  first_content_target_ms: number;
  supplier_reserve_limit?: { currency: string; atoms: string } | undefined;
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
