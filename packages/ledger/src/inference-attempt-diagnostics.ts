import type { SQL } from "bun";
import type { ProviderResponseObservation } from "@gateway/ai";
import type { Usage } from "@gateway/ai/values";
import type { ReservationFundingSide, ReservationQuote } from "@gateway/kernel";
import type { EstimatedTokenDimension } from "./types.ts";

export type ReconciliationReason =
  | "usage_missing"
  | "usage_incomplete"
  | "usage_invalid"
  | "usage_conflict"
  | "response_body_limit"
  | "upstream_outcome_unobserved"
  | "upstream_fee_unconfirmed"
  | "ledger_commit_unconfirmed"
  | "hold_expired";

export type ReservationPolicyDiagnostic = {
  revision: number;
  mode: "REGULAR" | "STRICT";
  rule_ids: string[];
  rule_names: string[];
  clamp_reasons: (ReservationFundingSide | "CONTEXT" | "SUPPLIER_RESERVE_LIMIT")[];
  customer_quote?: ReservationQuote;
  supplier_quote?: ReservationQuote;
};

export type InferenceAttemptDiagnostic = ProviderResponseObservation & {
  provider_error?: NonNullable<ProviderResponseObservation["provider_error"]> & {
    rule_digest?: string;
  };
  adapted_finish_reasons?: ProviderResponseObservation["finish_reasons"];
  adapted_provider_error?: ProviderResponseObservation["provider_error"];
  adapted_response_id?: string;
  adapted_response_status?: string;
  adapted_terminal_event?: string;
  order: number;
  channel: string;
  channel_id?: string;
  route_id?: string;
  upstream_model?: string;
  provider_name?: string;
  provider_version?: string;
  provider_plugin_id?: string;
  dispatch?: "not_sent" | "uncertain" | "sent";
  upstream_status?: number;
  upstream_protocol_complete?: boolean;
  response_body_complete?: boolean;
  upstream_request_id?: string;
  requested_output_tokens?: string;
  sent_output_tokens?: string;
  reserved_output_tokens?: number;
  output_limit_source?: "request" | "gateway" | "request_or_gateway" | "provider_adapter";
  reservation_policy?: ReservationPolicyDiagnostic;
  input_reservation?: {
    visible_tokens: number;
    context_length?: number;
    context_input_tokens?: number;
    context_output_tokens?: number;
    tokenizer_input_tokens?: number;
    tokenizer_bound?:
      | {
          proof_id: string;
          tokens: number;
          max_extra_tokens: number;
          plugin_id: string;
          model_revision: string;
          template_sha256: string;
        }
      | {
          fallback:
            | "profile_mismatch"
            | "unsupported_request"
            | "count_unavailable"
            | "bound_exceeded"
            | "check_unavailable"
            | "revision_unavailable";
        };
    provider_input_tokens?: number;
    media_estimate_tokens: number;
    wire_text_estimate_tokens?: number;
    customer_price_ceiling?: string;
    supplier_price_ceiling?: string;
  };
  settlement_estimate?: Partial<
    Record<
      EstimatedTokenDimension,
      {
        method: "tokenizer" | "prepared_text" | "request_body" | "plaintext";
        initial: number;
        limited: number;
        fitted: string;
      }
    >
  >;
  response_body_limit?: {
    limit_bytes: number;
    observed_bytes_at_least?: number;
    declared_bytes?: number;
  };
  billing_usage?: {
    status: "complete" | "missing" | "incomplete" | "invalid" | "conflict";
    source?: "observed" | "estimated" | "observed_partial";
    estimated_dimensions?: EstimatedTokenDimension[];
    partial_observation?: true;
    missing_dimensions?: string[];
  };
  usage_outside_authorization?: { usage: Usage; source: "observed" | "estimated" };
  gateway_error?: { code: string; stage: string; message?: string };
  legacy_error?: { code: string; message?: string };
  reconciliation_reason?: ReconciliationReason;
};

export type InferenceAttemptWrite = {
  attempt_id: string;
  request_id: string;
  write_version: number;
  details: InferenceAttemptDiagnostic;
};

export async function writeInferenceAttempts(tx: SQL, rows: readonly InferenceAttemptWrite[]) {
  if (rows.length === 0) return;
  await inferenceAttemptInsert(tx, rows);
}

export function inferenceAttemptInsert(
  tx: SQL,
  rows: readonly InferenceAttemptWrite[],
  condition = tx`TRUE`,
) {
  const forOwner = tx`FROM incoming
    WHERE incoming.attempt_id = stored.attempt_id AND incoming.request_id = stored.request_id`;
  return tx`WITH incoming AS MATERIALIZED (
      SELECT DISTINCT ON (item.attempt_id, item.request_id) item.*
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb)
        AS item(attempt_id uuid, request_id uuid, write_version integer, details jsonb)
      WHERE ${condition}
      ORDER BY item.attempt_id, item.request_id, item.write_version DESC
    )
    INSERT INTO public.inference_attempt_diagnostics AS stored
      (attempt_id, request_id, write_version, details)
    SELECT DISTINCT ON (attempt_id) attempt_id, request_id, write_version, details
    FROM incoming
    ORDER BY attempt_id, write_version DESC, request_id
    ON CONFLICT (attempt_id) DO UPDATE
    SET (write_version, details) = (SELECT write_version, details ${forOwner})
    WHERE stored.write_version < (SELECT write_version ${forOwner})`;
}
