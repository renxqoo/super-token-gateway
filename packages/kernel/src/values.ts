import type { Dimension, Usage } from "@gateway/ai/values";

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
