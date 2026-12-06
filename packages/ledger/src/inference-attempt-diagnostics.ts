import type { SQL } from "bun";
import type { ProviderResponseObservation } from "@gateway/ai";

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

export type InferenceAttemptDiagnostic = ProviderResponseObservation & {
  adapted_finish_reasons?: ProviderResponseObservation["finish_reasons"];
  adapted_response_id?: string;
  adapted_response_status?: string;
  adapted_terminal_event?: string;
  order: number;
  channel: string;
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
  response_body_limit?: {
    limit_bytes: number;
    observed_bytes_at_least?: number;
    declared_bytes?: number;
  };
  billing_usage?: {
    status: "complete" | "missing" | "incomplete" | "invalid" | "conflict";
    source?: "observed" | "estimated" | "observed_partial";
    missing_dimensions?: string[];
  };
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
  const newest = new Map<string, InferenceAttemptWrite>();
  for (const row of rows) {
    const prior = newest.get(row.attempt_id);
    if (!prior || (prior.request_id === row.request_id && prior.write_version < row.write_version))
      newest.set(row.attempt_id, row);
  }
  return tx`INSERT INTO public.inference_attempt_diagnostics AS stored
      (attempt_id, request_id, write_version, details)
    SELECT item.attempt_id, item.request_id, item.write_version, item.details
    FROM jsonb_to_recordset(${JSON.stringify([...newest.values()])}::text::jsonb)
      AS item(attempt_id uuid, request_id uuid, write_version integer, details jsonb)
    WHERE ${condition}
    ORDER BY item.attempt_id
    ON CONFLICT (attempt_id) DO UPDATE
    SET write_version = EXCLUDED.write_version, details = EXCLUDED.details
    WHERE stored.request_id = EXCLUDED.request_id AND stored.write_version < EXCLUDED.write_version`;
}
