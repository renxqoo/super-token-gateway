import type { Pricing, ReservationQuote } from "../values.ts";
import type { AttrValue, Dimension, HostedToolDimension, Operation } from "@gateway/ai/values";

export type Rational = {
  numerator: string;
  denominator: string;
};

export type ExactRational = {
  numerator: bigint;
  denominator: bigint;
};

export type PricingSide = "CUSTOMER" | "SUPPLIER";
type PricingBasis = "PROVIDER_USAGE" | "INPUT_CHARACTERS" | "REQUEST_COMPLETION";
export type ExecutionMode = "SYNC" | "BATCH";

export type Quantizer = {
  min_units?: string;
  step?: string;
};

type CliffTier = {
  min_driver: string;
  rates: Partial<Record<Dimension, Rational>>;
  reasoning_rate?: Rational;
};

export type CliffRule = {
  driver: readonly Dimension[];
  tiers: readonly CliffTier[];
};

export type TieredRates =
  | {
      kind: "context";
      driver: readonly Dimension[];
      tiers: { min_driver: string; rates: Pricing["rates"] }[];
    }
  | { kind: "image_size"; tiers: { size: "1K" | "2K" | "4K"; rates: Pricing["rates"] }[] };

export type PointQuote = {
  rates: Pricing["rates"];
  tiered_rates?: TieredRates;
};

export type ProgressiveBand = {
  up_to: string | null;
  rate: Rational;
};

export type MatrixEntry = {
  match: Record<string, AttrValue>;
  rates: Partial<Record<Dimension, Rational>>;
  quantizers?: Partial<Record<Dimension, Quantizer>>;
  reasoning_rate?: Rational;
  min_charge_atoms?: string;
  max_charge_atoms?: string;
};

export type FormulaCustomExtractor = {
  readonly name: string;
  readonly source: "request" | "response";
  readonly path: string;
  readonly default_value?: string | undefined;
  readonly ceiling?: string | undefined;
};

export type FormulaDisplaySummary = {
  readonly prompt?: string | undefined;
  readonly completion?: string | undefined;
  readonly unit_label?: string | undefined;
};

export type FormulaSpec = {
  readonly version: 1;
  readonly mode: "expression" | "cost_plus";
  readonly expr: string;
  readonly reserve_expr?: string | undefined;
  readonly custom_extractors?: readonly FormulaCustomExtractor[] | undefined;
  readonly display_summary?: FormulaDisplaySummary | undefined;
  readonly async_calibrate?: boolean | undefined;
};

export type FormulaRuntimeContext = {
  readonly model: string;
  readonly operation: Operation;
  readonly service_tier?: string | undefined;
  readonly execution_mode?: ExecutionMode | undefined;
  readonly attrs?: Record<string, AttrValue> | undefined;
};

export type FormulaGuardrailCheck = {
  readonly id: string;
  readonly ok: boolean;
  readonly message: string;
};

export type FormulaPreviewSample = {
  readonly label: string;
  readonly actual_atoms: string;
  readonly reserve_atoms: string;
  readonly supplier_atoms: string | null;
  readonly gross_margin_atoms: string | null;
  readonly margin_bps: string | null;
  readonly terms: readonly { readonly name: string; readonly amount_major: string }[];
};

export type FormulaPreviewResult = {
  readonly valid: boolean;
  readonly errors: readonly string[];
  readonly uses_supplier_cost: boolean;
  readonly referenced_dimensions: readonly string[];
  readonly referenced_request_metrics: readonly string[];
  readonly referenced_attrs: readonly string[];
  readonly referenced_custom: readonly string[];
  readonly checks: readonly FormulaGuardrailCheck[];
  readonly samples: readonly FormulaPreviewSample[];
  readonly display_rates: {
    readonly prompt: string | null;
    readonly completion: string | null;
  };
};

export type PricingSpec = {
  media_pricing?: "partitioned" | "surcharge" | undefined;
  quantizers?: Partial<Record<Dimension, Quantizer>> | undefined;
  cliff?: CliffRule | undefined;
  progressive?: Partial<Record<Dimension, readonly ProgressiveBand[]>> | undefined;
  matrix?: readonly MatrixEntry[] | undefined;
  reasoning_rate?: Rational | undefined;
  min_charge_atoms?: string | undefined;
  max_charge_atoms?: string | undefined;
  formula?: FormulaSpec | undefined;
};

export type RateCard = {
  id: string;
  side: PricingSide;
  currency: string;
  basis: PricingBasis;
  model?: string;
  operation?: Operation | "*";
  rates: Partial<Record<Dimension, Rational>>;
  ceilings: Partial<Record<Dimension, string>>;
  media_pricing?: "partitioned" | "surcharge";
  quantizers?: Partial<Record<Dimension, Quantizer>>;
  cliff?: CliffRule;
  progressive?: Partial<Record<Dimension, readonly ProgressiveBand[]>>;
  matrix?: readonly MatrixEntry[];
  reasoning_rate?: Rational;
  min_charge_atoms?: string;
  max_charge_atoms?: string;
  formula?: FormulaSpec;
};

export type TimeWindow = {
  timezone: string;
  days_of_week?: readonly number[];
  start_minute: number;
  end_minute: number;
};

export type ModifierLayer = "PRODUCT" | "COMMERCIAL";
export type ModifierKind = "MULTIPLIER" | "EXACT_RATE_CARD";
export type StackingPolicy = "MULTIPLY" | "BEST_FOR_CUSTOMER" | "EXCLUSIVE";

export type ModifierMatch = {
  side?: PricingSide;
  currency?: string;
  model?: string;
  operation?: Operation | "*";
  execution_mode?: ExecutionMode;
  service_tier?: string;
  region?: string;
  billing_account_id?: string;
  customer_group_id?: string;
  channel_id?: string;
  upstream_account_id?: string;
  attrs?: Record<string, AttrValue>;
};

export type PriceModifier = {
  id: string;
  layer: ModifierLayer;
  kind: ModifierKind;
  stacking: StackingPolicy;
  priority: number;
  enabled: boolean;
  effective_from?: string;
  effective_to?: string;
  time_windows?: readonly TimeWindow[];
  match: ModifierMatch;
  multiplier?: Rational;
  rate_card?: RateCard;
};

export type FxRateVersion = {
  id: string;
  base_currency: string;
  quote_currency: string;
  rate: Rational;
  effective_from?: string;
  effective_to?: string;
};

export type PricingContext = {
  side: PricingSide;
  model: string;
  operation: Operation;
  currency: string;
  rated_at: string;
  execution_mode?: ExecutionMode;
  service_tier?: string;
  region?: string;
  attrs?: Record<string, AttrValue>;
  billing_account_id?: string;
  customer_group_id?: string;
  channel_id?: string;
  upstream_account_id?: string;
};

export type AppliedModifier = {
  id: string;
  layer: ModifierLayer;
  kind: ModifierKind;
  stacking: StackingPolicy;
  multiplier?: Rational;
  rate_card_id?: string;
};

export type PricingSnapshot = {
  version: 1;
  rated_at: string;
  side: PricingSide;
  currency: string;
  base_currency: string;
  base_currency_decimals?: number | undefined;
  rate_card_id: string;
  basis: PricingBasis;
  effective_card: RateCard;
  matched_matrix_index: number | null;
  applied_modifiers: readonly AppliedModifier[];
  fx_version_id: string | null;
  fx_rate: Rational | null;
  atom_fx_rate?: Rational | null;
  combined_multiplier: Rational;
  baseline_supplier_snapshot?: PricingSnapshot | undefined;
  formula_context?: FormulaRuntimeContext | undefined;
};

export type CostComponentBreakdown = {
  dimension: Dimension | "reasoning_tokens" | string;
  curve: "FLAT" | "CLIFF" | "PROGRESSIVE" | "REASONING" | "FORMULA";
  raw_quantity: string;
  quantized_quantity: string;
  numerator: string;
  denominator: string;
};

export type CostBreakdown = {
  currency: string;
  rate_card_id: string;
  matched_cliff_tier_index: number | null;
  components: readonly CostComponentBreakdown[];
  pre_modifier_numerator: string;
  pre_modifier_denominator: string;
  combined_multiplier: Rational;
  raw_atoms: bigint;
  clamped_by: "MIN_CHARGE" | "MAX_CHARGE" | null;
  total_atoms: bigint;
};

export type SnapshotReservationMeasurement = {
  inputCharacters?: string | undefined;
  estimatedInputTokens?: number | undefined;
  tokenizerBoundApplied?: boolean;
  visibleInputTokens?: number | undefined;
  images?: unknown;
  pages?: number | undefined;
  searchUnits?: number | undefined;
  maxToolCalls?: Partial<Record<HostedToolDimension, number>> | undefined;
  maxTotalToolCalls?: number | undefined;
  authorizedHostedTools?: ReadonlySet<HostedToolDimension> | null | undefined;
  durationMs?: Partial<Record<"audio_ms" | "music_ms" | "video_ms", number>> | undefined;
  durationSeconds?: Partial<Record<"audio_seconds" | "video_seconds", string>> | undefined;
  requestMetrics?: Readonly<Record<string, string>> | undefined;
  customMetrics?: Readonly<Record<string, string>> | undefined;
  attrs?: Readonly<Record<string, AttrValue>> | undefined;
};

export type SnapshotReservationQuote = ReservationQuote & {
  rate_card_id: string;
  matched_cliff_tier_index: number | null;
};

export type MarginPolicy = {
  allow_negative_margin?: boolean;
  min_margin_bps?: bigint;
  max_loss_atoms?: bigint;
};

export type MarginEvaluation = {
  comparable: boolean;
  customer_currency: string;
  supplier_currency: string;
  customer_atoms: bigint;
  supplier_atoms: bigint;
  normalized_supplier_atoms: bigint | null;
  gross_margin_atoms: bigint | null;
  margin_bps: bigint | null;
  is_negative_margin: boolean | null;
  allowed: boolean;
  reason: string | null;
};

export type AccountPricingOverrideCandidate = {
  id: string;
  model_name: string;
  operation: string;
  override_kind: "EXACT_PRICE" | "MULTIPLIER";
  billing_price_id: string | null;
  multiplier_numerator: string | null;
  multiplier_denominator: string | null;
  enabled: boolean;
};

export type OverridePriceLookup = {
  side: PricingSide;
  currency: string;
  rates: Pricing["rates"];
};
