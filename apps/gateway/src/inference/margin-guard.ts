import { GatewayError } from "@gateway/contracts";
import {
  evaluateMarginGuard,
  resolveMarginGuardRule,
  type ReservationMeasurement,
} from "@gateway/kernel";
import { convertAtomsBySnapshotFx, type EffectiveCustomerPrice } from "../pricing.ts";
import type { HydratedCandidate } from "../proxy-state.ts";
import type { InferenceRequest } from "./types.ts";

export type MarginGuardEvaluation =
  | {
      allowed: true;
      subsidyLossAtoms: bigint;
      budgetCurrency: string | null;
      maxLossPerHourAtoms: bigint | null;
      mode: "no_loss" | "budgeted_subsidy" | "availability_first" | null;
    }
  | { allowed: false; error: GatewayError };

export type AmbiguousRetryCostCeiling = {
  limit: bigint;
  currency: string;
  channelId: string;
};

export function findViolatedAmbiguousCostCeiling(
  request: InferenceRequest,
  ceilings: readonly AmbiguousRetryCostCeiling[],
  supplierAtoms: bigint,
  supplierCurrency: string,
): AmbiguousRetryCostCeiling | undefined {
  if (ceilings.length === 0) return undefined;
  const fxNowMs = Date.now();
  return ceilings.find((ceiling) => {
    const converted = convertAtomsBySnapshotFx(
      request.snap,
      supplierAtoms,
      supplierCurrency,
      ceiling.currency,
      fxNowMs,
      "ceil",
    );
    return converted === null || converted > ceiling.limit;
  });
}

export function checkMarginGuard(input: {
  request: InferenceRequest;
  accounting: {
    quote(
      candidate: HydratedCandidate,
      customer: EffectiveCustomerPrice,
      measurement: ReservationMeasurement,
      outputBound?: number,
    ): { customerAtoms: string; supplierAtoms: string };
  };
  cand: HydratedCandidate;
  candBilling: EffectiveCustomerPrice;
  switchMeasurement: ReservationMeasurement;
  quote: { customerAtoms: string; supplierAtoms: string };
  bound: number;
}): MarginGuardEvaluation {
  const { request, accounting, cand, candBilling, switchMeasurement, quote, bound } = input;
  const { deps, operation, routing } = request;
  const policy = routing.failover.marginGuard;
  if (!policy) {
    return {
      allowed: true,
      subsidyLossAtoms: 0n,
      budgetCurrency: null,
      maxLossPerHourAtoms: null,
      mode: null,
    };
  }

  const marginRule = resolveMarginGuardRule(
    policy,
    request.billingAccount.customer_group_id ?? undefined,
  );
  const blockMargin = (message: string): MarginGuardEvaluation => {
    deps.healthCollector?.recordAttemptOutcome({
      channelId: cand.channel.id,
      model: request.model.name,
      success: false,
      marginGuardBlocked: true,
    });
    return {
      allowed: false,
      error: new GatewayError(503, "margin_guard_blocked", message),
    };
  };
  const expectedOutputForMargin =
    request.state.adaptiveRouting.outputEstimate(
      `${request.model.name}\0${operation}\0${request.isStream}`,
      bound,
    ) ?? Math.min(bound, 512);
  const marginQuote =
    cand.costPrice.basis === "PROVIDER_USAGE" && expectedOutputForMargin < bound
      ? accounting.quote(cand, candBilling, switchMeasurement, expectedOutputForMargin)
      : quote;
  const customerCurrency = candBilling.customerSnapshot?.currency ?? candBilling.price.currency;
  const supplierCurrency = candBilling.supplierSnapshot?.currency ?? cand.costPrice.currency;
  const fxNowMs = Date.now();
  const supplierInCustomerCurrency = convertAtomsBySnapshotFx(
    request.snap,
    BigInt(marginQuote.supplierAtoms),
    supplierCurrency,
    customerCurrency,
    fxNowMs,
    "ceil",
  );
  if (supplierInCustomerCurrency === null) {
    if (marginRule.mode === "availability_first") {
      return {
        allowed: true,
        subsidyLossAtoms: 0n,
        budgetCurrency: null,
        maxLossPerHourAtoms: null,
        mode: marginRule.mode,
      };
    }
    return blockMargin("Missing FX rate to verify the margin guard");
  }

  const budgetCurrency = marginRule.currency ?? customerCurrency;
  const customerInBudget =
    budgetCurrency === customerCurrency
      ? BigInt(marginQuote.customerAtoms)
      : convertAtomsBySnapshotFx(
          request.snap,
          BigInt(marginQuote.customerAtoms),
          customerCurrency,
          budgetCurrency,
          fxNowMs,
          "floor",
        );
  const supplierInBudget =
    budgetCurrency === customerCurrency
      ? supplierInCustomerCurrency
      : (convertAtomsBySnapshotFx(
          request.snap,
          BigInt(marginQuote.supplierAtoms),
          supplierCurrency,
          budgetCurrency,
          fxNowMs,
          "ceil",
        ) ??
        convertAtomsBySnapshotFx(
          request.snap,
          supplierInCustomerCurrency,
          customerCurrency,
          budgetCurrency,
          fxNowMs,
          "ceil",
        ));
  if (customerInBudget === null || supplierInBudget === null) {
    if (marginRule.mode === "availability_first") {
      return {
        allowed: true,
        subsidyLossAtoms: 0n,
        budgetCurrency: null,
        maxLossPerHourAtoms: null,
        mode: marginRule.mode,
      };
    }
    return blockMargin("Missing FX rate to evaluate the margin guard currency");
  }

  const evalRes = evaluateMarginGuard({
    rule: marginRule,
    estimatedCustomerAtoms: customerInBudget,
    estimatedSupplierAtoms: supplierInBudget,
  });
  if (!evalRes.allowed) {
    return blockMargin("Route exceeds the configured margin loss threshold");
  }
  return {
    allowed: true,
    subsidyLossAtoms: evalRes.expectedLossAtoms,
    budgetCurrency,
    maxLossPerHourAtoms: marginRule.maxLossPerHourAtoms,
    mode: marginRule.mode,
  };
}

export type CommittedSubsidyBudget = {
  scopeKey: string | null;
  budgetCurrency: string | null;
  estimatedLossAtoms: bigint;
  maxLossPerHourAtoms: bigint | null;
  mode: "no_loss" | "budgeted_subsidy" | "availability_first" | null;
  bucketNowMs: number;
  reconciled: boolean;
};

export async function commitSubsidyBudget(input: {
  request: InferenceRequest;
  cand: HydratedCandidate;
  evaluation: Extract<MarginGuardEvaluation, { allowed: true }>;
}): Promise<
  { allowed: true; committed: CommittedSubsidyBudget } | { allowed: false; error: GatewayError }
> {
  const { request, cand, evaluation } = input;
  const { deps } = request;
  const bucketNowMs = Date.now();
  const hasBudgetScope =
    evaluation.mode === "budgeted_subsidy" &&
    evaluation.maxLossPerHourAtoms !== null &&
    evaluation.budgetCurrency !== null;
  const scopeKey = hasBudgetScope
    ? `${
        request.billingAccount.customer_group_id
          ? `group:${request.billingAccount.customer_group_id}`
          : `model:${request.model.name}`
      }:${evaluation.budgetCurrency}`
    : null;
  if (evaluation.subsidyLossAtoms > 0n && scopeKey && evaluation.maxLossPerHourAtoms !== null) {
    const budgetRes = await deps.cluster.consumeHourlySubsidyBudget(
      scopeKey,
      evaluation.subsidyLossAtoms,
      evaluation.maxLossPerHourAtoms,
      bucketNowMs,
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
        error: new GatewayError(503, "margin_guard_blocked", "Hourly subsidy budget exhausted"),
      };
    }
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
  }
  return {
    allowed: true,
    committed: {
      scopeKey,
      budgetCurrency: evaluation.budgetCurrency,
      estimatedLossAtoms: evaluation.subsidyLossAtoms,
      maxLossPerHourAtoms: evaluation.maxLossPerHourAtoms,
      mode: evaluation.mode,
      bucketNowMs,
      reconciled: false,
    },
  };
}

export async function refundSubsidyBudgetOnNotExecuted(
  request: InferenceRequest,
  committed: CommittedSubsidyBudget | null | undefined,
): Promise<void> {
  if (!committed || committed.reconciled) return;
  committed.reconciled = true;
  if (!committed.scopeKey || committed.estimatedLossAtoms <= 0n) return;
  await request.deps.cluster
    .adjustHourlySubsidyBudget(
      committed.scopeKey,
      -committed.estimatedLossAtoms,
      committed.bucketNowMs,
    )
    .catch(() => undefined);
}

export function computeRealizedSubsidyLoss(input: {
  request: InferenceRequest;
  customerAtoms: bigint;
  customerCurrency: string;
  supplierCostAtoms: bigint;
  supplierCurrency: string;
  budgetCurrency: string;
  fallbackLossAtoms?: bigint;
}): bigint {
  const {
    request,
    customerAtoms,
    customerCurrency,
    supplierCostAtoms,
    supplierCurrency,
    budgetCurrency,
    fallbackLossAtoms = 0n,
  } = input;
  const fxNowMs = Date.now();
  const customerInBudget =
    customerCurrency === budgetCurrency
      ? customerAtoms
      : convertAtomsBySnapshotFx(
          request.snap,
          customerAtoms,
          customerCurrency,
          budgetCurrency,
          fxNowMs,
          "floor",
        );
  const supplierInBudget =
    supplierCurrency === budgetCurrency
      ? supplierCostAtoms
      : convertAtomsBySnapshotFx(
          request.snap,
          supplierCostAtoms,
          supplierCurrency,
          budgetCurrency,
          fxNowMs,
          "ceil",
        );
  if (customerInBudget === null || supplierInBudget === null) return fallbackLossAtoms;
  return supplierInBudget > customerInBudget ? supplierInBudget - customerInBudget : 0n;
}

export async function reconcileSettledSubsidyBudget(input: {
  request: InferenceRequest;
  cand: HydratedCandidate;
  committed: CommittedSubsidyBudget | undefined;
  realizedLossAtoms: bigint;
}): Promise<void> {
  const { request, cand, committed, realizedLossAtoms } = input;
  if (!committed || committed.reconciled) return;
  committed.reconciled = true;
  if (!committed.scopeKey) return;
  const delta = realizedLossAtoms - committed.estimatedLossAtoms;
  if (delta === 0n) return;
  const updatedUsed = await request.deps.cluster
    .adjustHourlySubsidyBudget(committed.scopeKey, delta, committed.bucketNowMs)
    .catch(() => null);
  if (updatedUsed === null || delta <= 0n) return;
  const limit = committed.maxLossPerHourAtoms;
  if (limit === null || limit <= 0n) return;
  const prevUsed = updatedUsed > delta ? updatedUsed - delta : 0n;
  const prevRatio = Number(prevUsed) / Number(limit);
  const ratio = Number(updatedUsed) / Number(limit);
  if (prevUsed < limit && updatedUsed >= limit) {
    request.deps.healthCollector?.recordEvent({
      channel_id: cand.channel.id,
      model: request.model.name,
      event_type: "SUBSIDY_BUDGET_EXHAUSTED",
      severity: "critical",
      reason: "hourly_subsidy_budget_exhausted_on_settlement",
      detail: {
        scope: committed.scopeKey,
        used_atoms: updatedUsed.toString(),
        limit_atoms: limit.toString(),
        delta_atoms: delta.toString(),
      },
    });
  } else if (prevRatio < 0.8 && ratio >= 0.8) {
    request.deps.healthCollector?.recordEvent({
      channel_id: cand.channel.id,
      model: request.model.name,
      event_type: "SUBSIDY_BUDGET_WARN",
      severity: "warn",
      reason: "hourly_subsidy_budget_80pct_on_settlement",
      detail: {
        scope: committed.scopeKey,
        used_atoms: updatedUsed.toString(),
        limit_atoms: limit.toString(),
        ratio,
      },
    });
  }
}
