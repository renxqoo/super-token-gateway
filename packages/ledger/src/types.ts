import type { ReservationTerms, FrozenPriceDigests } from "./settlement-pricing.ts";
import type { SupplierAttemptAction, SupplierOverrun } from "./supplier-overrun.ts";
import type { InferenceAttemptWrite } from "./inference-attempt-diagnostics.ts";
import type {
  AdaptiveRoutingSetting,
  BudgetClampResult,
  ModifierKind,
  ModifierLayer,
  ModifierMatch,
  Pricing,
  PricingSnapshot,
  PricingSpec,
  PublishedRequestReservationPolicy,
  StackingPolicy,
  TimeWindow,
} from "@gateway/kernel";
import type { Operation, Usage } from "@gateway/ai/values";
import type {
  AdapterOverrides,
  BillingAccountRoutingPreferences,
  SpendLimitWindow,
} from "./provider-types.ts";
import type { ProviderPluginConfig } from "@gateway/ai";
import type { SettlementAuthorization } from "./types-reconciliation.ts";
import type { LotKind } from "./wallet-adjustment-types.ts";
export type * from "./provider-types.ts";
export type * from "./wallet-adjustment-types.ts";
export type * from "./types-health.ts";
export type * from "./supplier-funds-types.ts";
import type { SupplierFundingHint, SupplierFundingObservation } from "./supplier-funds-types.ts";
import type { ChannelRuntimeOverrideRecord, RouteRetryPolicy } from "./types-health.ts";

export type RoutingStrategy = "WEIGHTED" | "ROUND_ROBIN" | "LEAST_LATENCY";

export type WalletPolicy = "GIFT_FIRST" | "CASH_FIRST" | "EARLIEST_EXPIRY";

export type PriceSide = "CUSTOMER" | "SUPPLIER";

export type PriceBasis = "PROVIDER_USAGE" | "REQUEST_COMPLETION" | "INPUT_CHARACTERS";

export type ChargePolicy = "CHARGE_CUSTOMER" | "PLATFORM_ABSORB";

export type EstimatedTokenDimension = "input_tokens" | "output_tokens";

export type SettlementBasis =
  | "observed"
  | "estimated"
  | "observed_partial"
  | "request_completion"
  | "input_characters"
  | "receipt"
  | "manual"
  | "unrecorded";

export type ChargeSettlementBasis = {
  customer: SettlementBasis;
  supplier: SettlementBasis;
  estimated_dimensions: EstimatedTokenDimension[] | null;
};

export type PluginCapability = "CONTENT" | "PROVIDER" | "TOKENIZER";

export type PluginKind = "WASM" | "WEBHOOK" | "DECLARATIVE";

type PluginAction = "PASS" | "TRANSFORM" | "BLOCK";

export type BillingAccountRecord = {
  id: string;
  source_revision?: number;
  external_ref: string | null;
  customer_group_id?: string | null;
  routing_preferences?: BillingAccountRoutingPreferences;
  name: string;
  currency: string;
  rpm: number;
  tpm: number;
  concurrency: number;
  enabled: boolean;
};

export type ApiKeyRecord = {
  enterprise_member_id?: string;
  id: string;
  billing_account_id: string;
  name: string;
  verifier: string;
  prefix: string;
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
  spend_limit_window: SpendLimitWindow;
};

export type ApiKeySpendSnapshot = {
  id: string;
  billing_account_id: string;
  spend_limit_atoms: string | null;
  spend_limit_window: SpendLimitWindow;
  spend_window_start: string;
  spent_atoms: string;
  reserved_atoms: string;
  remaining_atoms: string | null;
};

export type BillingAccountPricingOverrideRecord = {
  id: string;
  billing_account_id: string;
  model_name: string;
  operation: string;
  override_kind: "EXACT_PRICE" | "MULTIPLIER";
  billing_price_id: string | null;
  multiplier_numerator: string | null;
  multiplier_denominator: string | null;
  enabled: boolean;
};

export type AsyncTaskStatus = "QUEUED" | "PROCESSING" | "SUCCEEDED" | "FAILED" | "CANCELLED";

export type AsyncTaskFailureCategory =
  | "UPSTREAM_SYSTEM"
  | "CONTENT_POLICY"
  | "INVALID_INPUT"
  | "USER_CANCELLED"
  | "UPSTREAM_BILLED"
  | "TIMEOUT"
  | "UNKNOWN";

export type AsyncTaskRefundEligibility =
  | "PENDING"
  | "AUTO_REFUNDED"
  | "DENIED_USER_CANCELLED"
  | "DENIED_POLICY_OR_CLIENT"
  | "DENIED_UPSTREAM_BILLED"
  | "DENIED_ABUSE_LIMIT"
  | "MANUAL_REVIEW"
  | "NOT_APPLICABLE";

export type AsyncTaskRecord = {
  id: string;
  request_id: string;
  charge_id: string | null;
  billing_account_id: string;
  api_key_id: string | null;
  channel_id: string;
  provider_plugin_id: string | null;
  model: string;
  operation: string;
  upstream_task_id: string;
  status: AsyncTaskStatus;
  user_cancelled: boolean;
  upstream_billed: boolean;
  failure_category: AsyncTaskFailureCategory | null;
  refund_eligibility: AsyncTaskRefundEligibility;
  refund_id: string | null;
  result_json: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
};

export type UpstreamAccountRecord = {
  id: string;
  name: string;
  state: "ACTIVE" | "DISABLED" | "RECONCILE_REQUIRED";
  revision: string;
};

export type ChannelRecord = {
  id: string;
  account_id: string;
  name: string;
  adapter_version_id: string;
  base_url: string;
  secret_ciphertext: string;
  rpm: number;
  concurrency: number;
  state: import("@gateway/kernel").ChannelState;
  connection_revision: number;
  verified_connection_revision: number | null;
  routing_policy: Record<string, unknown>;
  adapter_config: AdapterOverrides;
  config_revision: number;
};

export type ModelRecord = {
  name: string;
  operations: Operation[];
  routing_strategy: RoutingStrategy;
  adaptive_routing?: AdaptiveRoutingSetting;
  max_output_tokens: number;
  context_length?: number | null;
  enabled: boolean;
};

export type PriceVersionRecord = {
  id: string;
  side: PriceSide;
  currency: string;
  basis: PriceBasis;
  rates: Pricing["rates"];
  ceilings: Record<string, string>;
  pricing_spec?: PricingSpec | null;
  source_digest: string;
};

export type PricingModifierRecord = {
  id: string;
  layer: ModifierLayer;
  kind: ModifierKind;
  stacking: StackingPolicy;
  priority: number;
  enabled: boolean;
  effective_from: string | null;
  effective_to: string | null;
  time_windows: TimeWindow[] | null;
  match: ModifierMatch;
  multiplier_numerator: string | null;
  multiplier_denominator: string | null;
  rate_card_price_version_id: string | null;
};

export type FxRateVersionRecord = {
  cancelled_at?: string;
  cancelled_by?: string;
  id: string;
  base_currency: string;
  quote_currency: string;
  rate_numerator: string;
  rate_denominator: string;
  effective_from: string;
  effective_to: string | null;
  source_digest: string;
};

export type ChargePricingSnapshot = {
  customer?: PricingSnapshot;
  supplier?: PricingSnapshot;
};

export type PluginPipelineStep = {
  plugin_id: string;
  priority: number;
  enabled?: boolean;
  charge_policy?: ChargePolicy;
};

export type RouteRecord = {
  id: string;
  model_name: string;
  channel_id: string;
  upstream_model: string;
  operation_allowlist: Operation[] | null;
  operations: Operation[];
  priority: number;
  weight: number;
  billing_price_id: string;
  cost_version_id: string;
  request_policy: Record<string, unknown>;
  adapter_overrides: AdapterOverrides;
  plugin_pipeline: PluginPipelineStep[];
  retry_policy: RouteRetryPolicy;
  enabled: boolean;
};

export type RouteConfiguration = Omit<RouteRecord, "operations">;

export type WebhookPluginConfig = {
  url: string;
  headers?: Record<string, string>;
  timeout_ms?: number;
  stream_mode?: "HOLD_UNTIL_APPROVED" | "STREAM_AND_CUTOFF";
  window_chars?: number;
  window_ms?: number;
  max_buffer_bytes?: number;
  overlap_bytes?: number;
  max_concurrency?: number;
  max_response_bytes?: number;
  failure_policy?: "FAIL_CLOSED" | "FAIL_OPEN";
  charge_policy?: ChargePolicy;
  circuit_failure_threshold?: number;
  circuit_open_ms?: number;
};

export type WasmPluginManifest = {
  hooks: ("on_request" | "on_response" | "on_stream_chunk" | "on_stream_end")[];
  max_memory_bytes?: number;
  fuel_budget?: number;
  fuel_per_byte?: number;
  max_input_bytes?: number;
  deterministic_text_only?: boolean;
  window_bytes?: number;
  charge_policy?: ChargePolicy;
  failure_policy?: "FAIL_CLOSED" | "FAIL_OPEN";
};

export type PluginRecord = {
  id: string;
  name: string;
  version: string;
  capability: PluginCapability;
  kind: PluginKind;
  digest: string;
  wasm_bytes: Uint8Array | null;
  webhook_config: WebhookPluginConfig | null;
  provider_config: ProviderPluginConfig | null;
  signature: string | null;
  signing_key_id: string | null;
  manifest: Record<string, unknown>;
  enabled: boolean;
  builtin?: boolean;
  created_at?: string;
};

export type PluginReleaseTarget =
  | { channel_id: string; adapter_version_id: string }
  | { route_id: string; plugin_pipeline: PluginPipelineStep[] }
  | { plugin_id: string; available: boolean };

export type PluginReleaseChange = {
  before: PluginReleaseTarget;
  after: PluginReleaseTarget;
};

export type EpochStamp = {
  version: number;
  lineageToken: string;
};

export type ConfigSnapshot = {
  epoch: number;
  requestReservationPolicy?: PublishedRequestReservationPolicy;
  lineageToken?: string;
  billingAccounts: Map<string, BillingAccountRecord>;
  keysByVerifier: Map<string, ApiKeyRecord>;
  accounts: Map<string, UpstreamAccountRecord>;
  channels: Map<string, ChannelRecord>;
  channelRuntimeOverrides?: Map<string, ChannelRuntimeOverrideRecord>;
  models: Map<string, ModelRecord>;
  prices: Map<string, PriceVersionRecord>;
  pricingOverridesByBillingAccount: Map<string, BillingAccountPricingOverrideRecord[]>;
  pricingModifiers?: PricingModifierRecord[];
  fxRateVersions?: FxRateVersionRecord[];
  routesByModel: Map<string, RouteRecord[]>;
  plugins: Map<string, PluginRecord>;
  revokedPlugins: ReadonlySet<string>;
};

export type HoldLotAllocation = {
  lot_id: string;
  amount_atoms: string;
};

export type LeaseLotAllocation = {
  lot_id: string;
  amount_atoms: string;
  expires_at_ms: number | null;
};

export type ChargeLotAllocation = {
  lot_id: string;
  amount_atoms: string;
  refunded_atoms: string;
};

export type SupplierHoldEntry = {
  attempt_id: string;
  usage_authorization?: SettlementAuthorization;
  price_digests?: FrozenPriceDigests;
  model?: string;
  cost_version_id?: string;
  customer_price_version_id?: string;
  customer_price_adjustment?: {
    override_id: string | null;
    discount_numerator: string | null;
    discount_denominator: string | null;
  };
  customer_pricing_snapshot?: PricingSnapshot;
  supplier_pricing_snapshot?: PricingSnapshot;
  provider_request_id?: string;
  account_id: string;
  channel_id: string;
  currency: string;
  cell: number;
  held_atoms: string;
  overrun?: SupplierOverrun;
  state: "HELD" | "RELEASED" | "UNKNOWN" | "SETTLED";
  resolution?: {
    action: "RELEASE" | "SETTLE";
    supplier_cost_atoms: string;
    evidence_ref: string;
    reason: string;
    actor: string;
  };
};

export type ResolveSupplierAttemptInput = {
  operation_id?: string | undefined;
  expected_sequence?: number | undefined;
  request_id: string;
  attempt_id: string;
  evidence_ref: string;
  reason: string;
  actor: string;
} & SupplierAttemptAction;

export type ResolveSupplierAttemptResult =
  | { ok: true; replayed: boolean; state: "RELEASED" | "SETTLED"; config_epoch?: number }
  | {
      ok: false;
      code: "supplier_attempt_not_found" | "supplier_attempt_conflict" | "invalid_supplier_cost";
    };

export type PluginAuditEntry = {
  plugin_id: string;
  version: string;
  hook: string;
  action: PluginAction;
  rule_code?: string;
  outcome_kind?: "content_decision" | "plugin_fault" | "host_capacity";
  fail_open?: boolean;
  latency_us: number;
  executions?: number;
};

export type AcquireHoldInput = {
  admission?: { signal: AbortSignal; deadline?: number | undefined };
  request_id: string;
  attempt_id: string;
  usage_authorization?: SettlementAuthorization;
  pricing_terms?: ReservationTerms;
  billing_account_id: string;
  api_key_id?: string | null;
  pricing_override_id?: string | null;
  discount_numerator?: string | null;
  discount_denominator?: string | null;
  currency: string;
  operation: Operation;
  model: string;
  idempotency_key: string | null;
  fingerprint: string;
  customer_atoms: string;
  supplier_account_id: string;
  supplier_cost_version_id?: string;
  customer_price_version_id?: string;
  customer_pricing_snapshot?: PricingSnapshot;
  supplier_pricing_snapshot?: PricingSnapshot;
  supplier_channel_id: string;
  supplier_currency: string;
  supplier_atoms: string;
  supplier_funding_hint?: SupplierFundingHint;
  expires_at: string;
  clamp_to_budget?: (maxCustomerAtoms: bigint) => BudgetClampResult | null;
};

export type AcquireHoldResult =
  | ({
      ok: true;
      request_id: string;
      wallet_id: string;
      held_atoms: string;
      credit_atoms: string;
      funding_revision?: string;
      effective_output_bound?: number;
    } & (
      | {
          replayed: false;
          supplier_cell: number;
          existing_state?: never;
          conversation_settlement?: true;
        }
      | { replayed: true; supplier_cell: number | null; existing_state: string }
    ))
  | {
      ok: false;
      code:
        | "wallet_not_found"
        | "wallet_frozen"
        | "insufficient_balance"
        | "key_spend_limit_exceeded"
        | "member_allocation_insufficient"
        | "member_not_active"
        | "idempotency_conflict"
        | "risk_budget_exhausted"
        | "supplier_unavailable"
        | "ledger_busy"
        | "invalid_amount"
        | "supplier_insufficient_balance";
      message: string;
      funding?: SupplierFundingObservation;
    };

export type SwitchSupplierInput = {
  failed_diagnostics?: InferenceAttemptWrite;
  request_id: string;
  failed_attempt_id: string;
  failed_outcome: "FAILED" | "UNKNOWN";
  next_attempt_id: string;
  next_usage_authorization?: SettlementAuthorization;
  next_pricing_terms?: ReservationTerms;
  next_model?: string;
  next_account_id: string;
  next_channel_id: string;
  next_currency: string;
  next_supplier_atoms: string;
  next_supplier_cost_version_id?: string;
  next_customer_price_version_id?: string;
  next_customer_price_adjustment?: SupplierHoldEntry["customer_price_adjustment"];
  next_customer_pricing_snapshot?: PricingSnapshot;
  next_supplier_pricing_snapshot?: PricingSnapshot;
  failed_provider_request_id?: string;
  required_customer_atoms?: string;
  expires_at?: string;
  clamp_to_budget?: (maxCustomerAtoms: bigint) => BudgetClampResult | null;
};

export type SwitchSupplierResult =
  | {
      ok: true;
      next_cell: number;
      held_atoms: string;
      effective_output_bound?: number;
    }
  | {
      ok: false;
      code:
        | "hold_not_active"
        | "insufficient_balance"
        | "invalid_amount"
        | "key_spend_limit_exceeded"
        | "member_allocation_insufficient"
        | "wallet_frozen"
        | "risk_budget_exhausted"
        | "supplier_unavailable"
        | "supplier_insufficient_balance"
        | "ledger_busy";
      message: string;
      funding?: SupplierFundingObservation;
    };

export type CommitTerminalInput = {
  confirm_delivery?: boolean;
  diagnostics?: InferenceAttemptWrite;
  provider_request_id?: string;
  request_id: string;
  billing_account_id?: string;
  selected_attempt_id: string;
  channel_id: string;
  billing_price_id: string;
  cost_version_id: string;
  api_key_id?: string | null;
  pricing_override_id?: string | null;
  discount_numerator?: string | null;
  discount_denominator?: string | null;
  usage: Usage;
  billing_pricing: Pricing;
  billing_basis: PriceBasis;
  input_characters?: string;
  supplier_pricing: Pricing;
  supplier_basis?: PriceBasis;
  supplier_currency: string;
  supplier_cost_atoms_override?: string;
  customer_pricing_snapshot?: PricingSnapshot;
  supplier_pricing_snapshot?: PricingSnapshot;
  plugin_audit?: PluginAuditEntry[];
  charge_policy?: ChargePolicy;
  moderation_blocked?: boolean;
  async_task?: {
    id: string;
    upstream_task_id: string;
    provider_plugin_id: string | null;
    upstream_connection?: {
      base_url: string;
      secret_ciphertext: string;
      adapter_config: AdapterOverrides;
    };
    result_json: Record<string, unknown>;
  };
};

export type CommitTerminalResult =
  | {
      ok: true;
      replayed: boolean;
      charge_id: string;
      async_task_id?: string;
      outcome: "SETTLED" | "RELEASED" | "DEBT" | "MODERATION_BLOCKED" | "UNKNOWN_RESOLVED";
      customer_atoms: string;
      funded_atoms: string;
      debt_atoms: string;
      supplier_cost_atoms: string;
    }
  | {
      ok: false;
      code:
        | "hold_not_found"
        | "invalid_state"
        | "invalid_upstream_usage"
        | "usage_alias_conflict"
        | "pricing_error"
        | "currency_mismatch";
      message: string;
    };

export type CreditWalletInput = {
  billing_account_id: string;
  currency: string;
  external_ref: string;
  amount_atoms: string;
  kind: LotKind;
  priority?: number;
  expires_at?: string | null;
  models?: string[];
  operations?: string[];
  reason?: string;
};

export type RefundChargeInput = {
  charge_id: string;
  external_ref: string;
  amount_atoms: string;
  reason: string;
};

export type AdjustChargeInput = {
  charge_id: string;
  external_ref: string;
  delta_atoms: string;
  reason: string;
};

export type SetWalletFreezeInput = {
  billing_account_id: string;
  currency: string;
  frozen: boolean;
  reason: string;
  actor?: string;
};

export type ReconciliationReceipt = {
  request_id: string;
  attempt_id: string;
  account_id: string;
  channel_id: string;
  currency: string;
  provider_request_id: string;
  evidence_ref: string;
  match_reason?: string | undefined;
  actor: string;
} & (
  | { verdict: "NOT_EXECUTED" }
  | { verdict: "FINAL"; supplier_cost_atoms: string; customer_usage?: Usage | undefined }
);

export type ReconciliationPolicy = {
  billing_account_id?: string | null | undefined;
  channel_id: string;
  supplier_currency: string;
  enabled: boolean;
  include_historical: boolean;
  age_seconds: number;
  max_customer_atoms: string;
  limit_atoms: string;
};

export type WalletSnapshot = {
  id: string;
  billing_account_id: string;
  currency: string;
  policy: WalletPolicy;
  available_atoms: string;
  reserved_atoms: string;
  spent_atoms: string;
  expired_atoms: string;
  debt_atoms: string;
  credit_limit_atoms: string;
  credit_reserved_atoms: string;
  credit_policy_version: string;
  manual_frozen: boolean;
  evidence_disputed: boolean;
  freeze_reason: string | null;
};

export type WalletLotSnapshot = {
  id: string;
  wallet_id: string;
  external_ref: string;
  kind: LotKind;
  priority: number;
  models: string[];
  operations: string[];
  expires_at: string | null;
  issued_atoms: string;
  available_atoms: string;
  reserved_atoms: string;
  spent_atoms: string;
  expired_atoms: string;
  adjusted_atoms: string;
  created_at: string;
};

export type WalletWithLotsSnapshot = WalletSnapshot & {
  reservation_breakdown?: { executing_atoms: string; pending_atoms: string; other_atoms: string };
  lots: WalletLotSnapshot[];
};

export type FundingOperationRecord = {
  id: string;
  side: "CUSTOMER" | "SUPPLIER";
  entity_id: string;
  billing_account_id: string | null;
  wallet_id: string | null;
  charge_id: string | null;
  account_id: string | null;
  kind: "CREDIT" | "REFUND" | "ADJUST" | "SUPPLIER_RECHARGE" | "SUPPLIER_ADJUST";
  external_ref: string;
  amount_atoms: string;
  currency: string;
  reason: string;
  payload: Record<string, unknown>;
  receipt: Record<string, unknown>;
  created_at: string;
};

export type FinanceSummaryCurrencyRow = {
  currency: string;
  charge_count: number;
  moderation_absorbed_count: number;
  customer_billed_atoms: string;
  customer_funded_atoms: string;
  customer_debt_atoms: string;
  customer_refunded_atoms: string;
  net_customer_revenue_atoms: string;
  supplier_cost_atoms: string | null;
  gross_margin_atoms: string | null;
  unconverted_supplier_currencies: string[];
  cash_topup_atoms: string;
  grant_issued_atoms: string;
  customer_adjustment_net_atoms: string;
  supplier_recharge_atoms: string;
  supplier_adjustment_net_atoms: string;
};

export type FinanceSummaryDimensionRow = {
  key: string;
  currency: string;
  charge_count: number;
  customer_billed_atoms: string;
  customer_refunded_atoms: string;
  net_customer_revenue_atoms: string;
  supplier_cost_atoms: string | null;
  gross_margin_atoms: string | null;
  unconverted_supplier_currencies: string[];
};

export type FinanceSummaryReport = {
  from: string | null;
  to: string | null;
  billing_account_id: string | null;
  currency: string | null;
  by_currency: FinanceSummaryCurrencyRow[];
  by_model: FinanceSummaryDimensionRow[];
  by_billing_account: FinanceSummaryDimensionRow[];
  by_channel: FinanceSummaryDimensionRow[];
};

export type OutboxEventRecord = {
  seq: string;
  event_id: string;
  kind: string;
  request_id: string | null;
  billing_account_id: string | null;
  payload: Record<string, unknown>;
  created_at: string;
};

export type ConservationAudit = {
  ok: boolean;
  unbalanced_journals: number;
  broken_lots: number;
  wallet_mismatches: number;
  reservation_mismatches: number;
  customer_ledger_mismatches: number;
  supplier_ledger_mismatches: number;
  open_holds: number;
  unknown_holds: number;
};

export * from "./types-reconciliation.ts";
export type { LedgerReservationMode, OutboxCoalescingMode } from "./leased-fast.ts";
