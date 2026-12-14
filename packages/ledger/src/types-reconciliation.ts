import type { UsageAuthorization } from "@gateway/ai";
import type { Usage } from "@gateway/ai/values";

export type SettlementAuthorization = UsageAuthorization & {
  cache_evidence?: "required";
  conversation_v1?: {
    transport: "json" | "sse";
    waiver_without_lookup?: true;
    adapter_version_id: string;
    upstream_model: string;
  };
};

export type DeliveryWrite = {
  attempt_id: string;
  pending_sequence: number;
  original_held_atoms?: string;
  leased?: boolean;
  write_result: "pending" | "completed" | "failed" | "unconfirmed";
  due_at: string;
  transport: "json" | "sse";
  prompt_tokens?: string;
  partition_floor?: Pick<Usage, "input_tokens" | "cached_input_tokens">;
  reasoning_tokens?: string;
  output_tokens?: string;
  missing_dimensions?: string[];
};

export type DeliveryReview = {
  reason: "NO_OUTPUT" | "UNCONFIRMED";
  usage?: Usage;
  report?: { actor: string; reason: string; reported_at: string };
  decision?: "CONFIRM_CHARGE" | "REFUND_REMAINDER" | "SETTLE" | "RELEASE";
  actor?: string;
  explanation?: string;
  reviewed_at?: string;
};

export type ResolveRequestInput = {
  expected_sequence?: number;
  operation_id?: string;
  evidence_ref?: string;
  scope?: "CUSTOMER" | "ALL";
  request_id: string;
  action: "OPEN_REVIEW" | NonNullable<DeliveryReview["decision"]>;
  billing_price_id?: string;
  usage?: Usage;
  supplier_cost_atoms?: string;
  supplier_cost_version_id?: string;
  reason: string;
  actor: string;
};

export type ReconciliationCaseFilter = "all" | "overrun" | "unknown" | "review" | "released";

export type ReconciliationCaseQuery = {
  limit?: number;
  offset?: number;
  min_age_days?: number;
  filter?: ReconciliationCaseFilter;
  billing_account_id?: string;
  account_id?: string;
  channel_id?: string;
  request_id?: string;
};

export type ReconciliationCaseCounts = {
  total: number;
  unknown: number;
  overrun: number;
  review: number;
  released: number;
};

export type SupplierPeriodStatementFilter = {
  from?: string;
  to?: string;
  account_id?: string;
  currency?: string;
};

export type SupplierPeriodStatementRow = {
  account_id: string;
  account_name: string | null;
  account_state: string | null;
  currency: string;
  opening_balance_atoms: string;
  period_recharge_atoms: string;
  period_cost_atoms: string;
  period_adjustment_net_atoms: string;
  closing_balance_atoms: string;
  live_balance_atoms: string;
  live_reserved_atoms: string;
  unknown_reserved_atoms: string;
  unknown_attempt_count: number;
  pending_overrun_count: number;
  pending_overrun_excess_atoms: string;
  reconciled: boolean;
};

export type SupplierPeriodStatementTotalRow = {
  currency: string;
  account_count: number;
  opening_balance_atoms: string;
  period_recharge_atoms: string;
  period_cost_atoms: string;
  period_adjustment_net_atoms: string;
  closing_balance_atoms: string;
  live_balance_atoms: string;
  live_reserved_atoms: string;
  unknown_reserved_atoms: string;
  unknown_attempt_count: number;
  pending_overrun_count: number;
  pending_overrun_excess_atoms: string;
  reconciled: boolean;
};

export type SupplierPeriodStatementReport = {
  from: string | null;
  to: string | null;
  account_id: string | null;
  currency: string | null;
  items: SupplierPeriodStatementRow[];
  totals_by_currency: SupplierPeriodStatementTotalRow[];
};

export type CustomerPeriodStatementFilter = {
  from?: string;
  to?: string;
  billing_account_id?: string;
  currency?: string;
  limit?: number;
  offset?: number;
  order?: "activity" | "account";
};

export type CustomerPeriodStatementRow = {
  wallet_id: string;
  billing_account_id: string;
  currency: string;
  opening_balance_atoms: string;
  opening_debt_atoms: string;
  opening_net_atoms: string;
  period_credit_atoms: string;
  period_cash_topup_atoms: string;
  period_grant_atoms: string;
  period_consumed_atoms: string;
  period_refunded_atoms: string;
  period_expired_atoms: string;
  period_transfer_net_atoms: string;
  period_adjustment_net_atoms: string;
  closing_balance_atoms: string;
  closing_debt_atoms: string;
  closing_net_atoms: string;
  live_available_atoms: string;
  live_reserved_atoms: string;
  live_debt_atoms: string;
  manual_frozen: boolean;
  evidence_disputed: boolean;
  reconciled: boolean;
};

export type CustomerPeriodStatementTotalRow = {
  currency: string;
  account_count: number;
  opening_balance_atoms: string;
  opening_debt_atoms: string;
  opening_net_atoms: string;
  period_credit_atoms: string;
  period_cash_topup_atoms: string;
  period_grant_atoms: string;
  period_consumed_atoms: string;
  period_refunded_atoms: string;
  period_expired_atoms: string;
  period_transfer_net_atoms: string;
  period_adjustment_net_atoms: string;
  closing_balance_atoms: string;
  closing_debt_atoms: string;
  closing_net_atoms: string;
  live_available_atoms: string;
  live_reserved_atoms: string;
  live_debt_atoms: string;
  reconciled: boolean;
};

export type CustomerPeriodStatementReport = {
  from: string | null;
  to: string | null;
  billing_account_id: string | null;
  currency: string | null;
  items: CustomerPeriodStatementRow[];
  total: number;
  limit: number;
  offset: number;
  totals_by_currency: CustomerPeriodStatementTotalRow[];
};
