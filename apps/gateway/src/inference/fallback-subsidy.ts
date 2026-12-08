import { GatewayError } from "@gateway/contracts";
import type { HydratedCandidate } from "../proxy-state.ts";
import type { InferenceAccounting } from "./accounting.ts";
import type { InferenceRequest } from "./types.ts";

export type FallbackMarginEvaluation =
  | {
      allowed: true;
      subsidyLossAtoms: bigint;
      budgetCurrency: string | null;
      maxLossPerHourAtoms: bigint | null;
      maxLossPerRequestAtoms?: bigint | null;
      mode: "no_loss" | "budgeted_subsidy" | "availability_first" | null;
    }
  | { allowed: false; error: GatewayError };

export async function reserveFallbackSubsidyBudget(input: {
  request: InferenceRequest;
  cand: HydratedCandidate;
  evaluation: Extract<FallbackMarginEvaluation, { allowed: true }>;
  accounting: InferenceAccounting;
  reservationId: string;
}): Promise<DispatchSubsidy | { allowed: false; error: GatewayError }> {
  const { request, cand, evaluation, accounting, reservationId } = input;
  const { deps } = request;
  let commit = () => {};
  let release: (() => Promise<void>) | undefined;
  if (
    evaluation.subsidyLossAtoms > 0n &&
    evaluation.mode === "budgeted_subsidy" &&
    evaluation.maxLossPerHourAtoms !== null &&
    evaluation.budgetCurrency !== null
  ) {
    const newRequestLoss =
      accounting.fallbackSubsidyUsed(evaluation.budgetCurrency) + evaluation.subsidyLossAtoms;
    if (newRequestLoss > (evaluation.maxLossPerRequestAtoms ?? 0n)) {
      deps.healthCollector?.recordAttemptOutcome({
        channelId: cand.channel.id,
        model: request.model.name,
        success: false,
        marginGuardBlocked: true,
      });
      return {
        allowed: false,
        error: new GatewayError(
          503,
          "margin_guard_blocked",
          "Request fallback subsidy budget exhausted",
        ),
      };
    }
    const baseScope = request.billingAccount.customer_group_id
      ? `group:${request.billingAccount.customer_group_id}`
      : `model:${request.model.name}`;
    const scopeKey = `${baseScope}:${evaluation.budgetCurrency}`;
    const budgetRes = await deps.cluster.consumeHourlySubsidyBudget(
      scopeKey,
      evaluation.subsidyLossAtoms,
      evaluation.maxLossPerHourAtoms,
      Date.now(),
      reservationId,
    );
    if (!budgetRes.allowed) {
      deps.healthCollector?.recordEvent({
        channel_id: cand.channel.id,
        model: request.model.name,
        event_type: "SUBSIDY_BUDGET_EXHAUSTED",
        severity: "critical",
        reason: "hourly_subsidy_budget_exhausted",
        detail: {
          scope: scopeKey,
          used_atoms: budgetRes.used_atoms.toString(),
          limit_atoms: budgetRes.limit_atoms.toString(),
        },
      });
      deps.healthCollector?.recordAttemptOutcome({
        channelId: cand.channel.id,
        model: request.model.name,
        success: false,
        marginGuardBlocked: true,
      });
      return {
        allowed: false,
        error: new GatewayError(
          503,
          "margin_guard_blocked",
          "Hourly fallback subsidy budget exhausted",
        ),
      };
    }
    const currency = evaluation.budgetCurrency;
    release = budgetRes.release;
    commit = () => {
      budgetRes.confirm?.();
      accounting.recordFallbackSubsidy(currency, newRequestLoss);
      if (budgetRes.previous_ratio < 0.8 && budgetRes.ratio >= 0.8) {
        deps.healthCollector?.recordEvent({
          channel_id: cand.channel.id,
          model: request.model.name,
          event_type: "SUBSIDY_BUDGET_WARN",
          severity: "warn",
          reason: "hourly_subsidy_budget_80pct",
          detail: {
            scope: scopeKey,
            used_atoms: budgetRes.used_atoms.toString(),
            limit_atoms: budgetRes.limit_atoms.toString(),
            ratio: budgetRes.ratio,
          },
        });
      }
    };
  }
  return {
    allowed: true,
    release,
    commit() {
      commit();
      if (evaluation.subsidyLossAtoms > 0n && evaluation.budgetCurrency) {
        deps.healthCollector?.recordAttemptOutcome({
          channelId: cand.channel.id,
          model: request.model.name,
          success: false,
          subsidyLoss: { currency: evaluation.budgetCurrency, atoms: evaluation.subsidyLossAtoms },
        });
      }
    },
  };
}

export type DispatchSubsidy = {
  allowed: true;
  release: (() => Promise<void>) | undefined;
  commit: () => void;
};
