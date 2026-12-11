import { authorizationForPrice } from "./authorization.ts";
import {
  hasMessagePricingMismatch,
  hostedToolCallLimit,
  inspectMeteredRequestSignals,
  measureReservationInput,
} from "@gateway/ai";
import { dispatchedPricingSignals, normalizeRoutePricingInput } from "./provider-binding.ts";
import type { AttemptOutcome, SettlementDetails, SettlementReceipt } from "./attempt/host.ts";
import { GatewayError } from "@gateway/contracts";
import type {
  AcquireHoldInput,
  CommitTerminalInput,
  SupplierFundingObservation,
} from "@gateway/ledger";
import {
  AMOUNT_DECIMALS,
  DomainError,
  quoteSnapshotReservation,
  type Rational,
  type ReservationMeasurement,
  type ReservationOutputBound,
} from "@gateway/kernel";
import { isConversationalOperation, type Dimension, ModelError } from "@gateway/ai/values";
import { resolveAttemptPricing, type EffectiveCustomerPrice } from "../pricing.ts";
import { fastUuid, type HydratedCandidate } from "../proxy-state.ts";
import type { InferenceRequest } from "./types.ts";
import type { InferenceTelemetry } from "./telemetry.ts";
import type { RequestIdentity } from "./request-identity.ts";
import { routeAttemptTimeoutMs } from "./failover-policy.ts";
import type { ProviderRoutingPreferences } from "./routing-extensions.ts";

export function mapHoldError(code: string, message: string): GatewayError {
  if (
    ["insufficient_balance", "key_spend_limit_exceeded", "member_allocation_insufficient"].includes(
      code,
    )
  ) {
    return new GatewayError(402, code, message);
  }
  if (["wallet_frozen", "wallet_not_found", "member_not_active"].includes(code)) {
    return new GatewayError(403, code, message);
  }
  if (code === "idempotency_conflict") return new GatewayError(409, code, message);
  if (code === "ledger_busy" || code === "hold_not_active") {
    return new GatewayError(503, code, message);
  }
  if (code === "supplier_unavailable" || code === "supplier_insufficient_balance") {
    return new GatewayError(503, code, message);
  }
  return new GatewayError(400, code, message);
}

function validateProviderPrice(
  max: NonNullable<ProviderRoutingPreferences["maxPrice"]>,
  customer: EffectiveCustomerPrice,
): void {
  const snapshot = customer.customerSnapshot;
  const card = snapshot?.effective_card;
  const rates = card?.rates ?? customer.price.rates;
  const multiplier = snapshot?.combined_multiplier ?? { numerator: "1", denominator: "1" };
  const atoms = 10n ** BigInt(AMOUNT_DECIMALS);
  const dimensions = [
    ["prompt", "input_tokens", 1_000_000n],
    ["completion", "output_tokens", 1_000_000n],
    ["request", "requests", 1n],
    ["image", "images", 1n],
  ] as const satisfies ReadonlyArray<readonly [keyof typeof max, Dimension, bigint]>;

  for (const [field, dim, units] of dimensions) {
    const limit = max[field];
    if (!limit) continue;
    const tiers = card?.cliff?.tiers ?? [undefined];
    const baseRates = card?.progressive?.[dim]?.map((band) => band.rate) ?? [rates[dim]];
    const candidates: (Rational | undefined)[] = tiers.flatMap((tier) => {
      const override = tier?.rates[dim];
      return override ? [override] : baseRates;
    });
    if (dim === "output_tokens") {
      candidates.push(...tiers.map((tier) => tier?.reasoning_rate ?? card?.reasoning_rate));
    }
    const denominator = BigInt(multiplier.denominator) * atoms * BigInt(limit.numerator);
    const numerator = BigInt(multiplier.numerator) * units * BigInt(limit.denominator);
    if (
      candidates.some(
        (rate) =>
          rate && BigInt(rate.numerator) * numerator > BigInt(rate.denominator) * denominator,
      )
    ) {
      throw new GatewayError(
        422,
        "price_limit_exceeded",
        `Provider exceeds the requested ${field} price limit`,
      );
    }
  }
}

type AttemptQuote = {
  candidate: HydratedCandidate;
  customer: EffectiveCustomerPrice;
  customerAtoms: string;
  supplierAtoms: string;
  outputBound?: ReservationOutputBound;
};

function authorizeMeasurement(
  customer: EffectiveCustomerPrice,
  measurement: ReservationMeasurement,
): ReservationMeasurement {
  const authorizedHostedTools = customer.meteredAllowedHostedTools ?? null;
  const maxToolCalls: ReservationMeasurement["maxToolCalls"] = {};
  if (customer.hostedToolLimits && authorizedHostedTools) {
    for (const dimension of authorizedHostedTools) {
      const cap = hostedToolCallLimit(customer.hostedToolLimits, dimension);
      if (cap !== undefined) maxToolCalls[dimension] = cap;
    }
  }
  return {
    ...measurement,
    authorizedHostedTools,
    maxToolCalls,
    maxTotalToolCalls: customer.hostedToolLimits?.total,
  };
}

function fundingCooldownMsFor(channelPolicy: Record<string, unknown> | undefined): number {
  const q =
    channelPolicy?.quarantine && typeof channelPolicy.quarantine === "object"
      ? (channelPolicy.quarantine as Record<string, unknown>)
      : undefined;
  return typeof q?.funding_cooldown_ms === "number" && q.funding_cooldown_ms > 0
    ? Math.min(q.funding_cooldown_ms, 3_600_000)
    : 30_000;
}

function fundingScope(quote: AttemptQuote) {
  return {
    accountId: quote.candidate.account.id,
    currency: quote.customer.supplierSnapshot?.currency ?? quote.candidate.costPrice.currency,
  };
}

type HoldDisposition = "release" | "release_customer" | "unknown";

export class InferenceAccounting {
  private heldCustomerAtoms = 0n;
  private heldSupplierAtoms = 0n;
  private acquired = false;
  private hold: "none" | "held" | "settled" | "deferred" = "none";
  private finalizing: Promise<boolean> | undefined;
  private dispatched = false;
  private _unknownAttempt = false;
  private subsidyByCurrency?: Map<string, bigint>;
  private pendingReason: ReturnType<InferenceTelemetry["reconciliationReason"]> | undefined;
  private providerRequestIds: Map<string, string> | undefined;
  private providerRequestIdWrites: Map<string, Promise<boolean>> | undefined;
  private _ratedAt: string | undefined;
  private heldModel: string | undefined;
  private heldAttemptId: string | undefined;
  private heldAttemptDisposition: "not_sent" | "at_risk" | "rejected" = "not_sent";

  constructor(
    private request: InferenceRequest,
    private readonly telemetry: InferenceTelemetry,
  ) {}

  useModelRequest(request: InferenceRequest): void {
    this.request = request;
  }

  private ratedAt(): string {
    return (this._ratedAt ??= new Date().toISOString());
  }

  private async finalize(mode: HoldDisposition): Promise<boolean> {
    const { ledger } = this.request.deps;
    const { requestId } = this.request;
    const attemptReason = mode !== "release" ? this.telemetry.reconciliationReason() : undefined;
    const knownFailedAttempt =
      mode === "unknown" && this.heldAttemptDisposition !== "at_risk"
        ? this.heldAttemptId
        : undefined;
    const reason = mode === "unknown" ? (this.pendingReason ?? attemptReason) : undefined;
    if (attemptReason && !knownFailedAttempt)
      this.telemetry.observeAttempt({ reconciliation_reason: attemptReason });
    const diagnostics = this.telemetry.attemptSnapshot(this.heldAttemptId);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (mode === "unknown")
          await ledger.markUnknown(
            requestId,
            this.providerRequestIds,
            reason,
            diagnostics,
            knownFailedAttempt,
          );
        else
          await ledger.releaseHold(
            requestId,
            mode === "release_customer" ? "CUSTOMER" : "ALL",
            this.providerRequestIds,
            diagnostics,
          );
        this.hold = "settled";
        return true;
      } catch {
        if (attempt === 0) await Bun.sleep(15);
      }
    }
    this.hold = "deferred";
    return false;
  }

  finalizeHold(mode: HoldDisposition): Promise<boolean> {
    if (this.hold === "none" || this.hold === "settled") return Promise.resolve(true);
    return (this.finalizing ??= this.finalize(mode).finally(() => {
      this.finalizing = undefined;
    }));
  }

  private resolvePrice(
    candidate: HydratedCandidate,
    body?: Record<string, unknown>,
    outputBound?: number,
  ) {
    const { snap, billingAccount, model, operation, clientBody, isStream } = this.request;
    const pricingInput = normalizeRoutePricingInput(
      snap,
      candidate.channel,
      candidate.route,
      operation,
      isStream,
      body ?? clientBody,
    );
    const signals = inspectMeteredRequestSignals(pricingInput, operation);
    const supplierSignals =
      !this.request.isMultipartOp &&
      (candidate.costPrice.pricing_spec?.matrix?.length || snap.pricingModifiers?.length)
        ? dispatchedPricingSignals(
            snap,
            candidate.channel,
            candidate.route,
            operation,
            isStream,
            body ?? clientBody,
            outputBound,
          )
        : undefined;
    return resolveAttemptPricing({
      snap,
      billingAccount,
      modelName: model.name,
      operation,
      candidate,
      ratedAt: () => this.ratedAt(),
      signals,
      ...(supplierSignals && { supplierSignals }),
      isStream,
    });
  }

  customerPrice(candidate: HydratedCandidate, body: Record<string, unknown>, outputBound?: number) {
    const customer = this.resolvePrice(candidate, body, outputBound);
    const limit = this.request.providerPrefs?.maxPrice;
    if (limit) validateProviderPrice(limit, customer);
    return customer;
  }

  estimateCustomerAtoms(candidate: HydratedCandidate): bigint | undefined {
    const { operation, clientBody, initialChars } = this.request;
    try {
      const customer = this.resolvePrice(candidate);
      return BigInt(
        this.quoteCustomerAtoms(
          customer,
          authorizeMeasurement(customer, {
            ...measureReservationInput(operation, clientBody, initialChars),
            estimatedInputTokens:
              initialChars === undefined ? undefined : Math.max(1, Math.ceil(initialChars / 4)),
          }),
        ),
      );
    } catch (error) {
      if (
        error instanceof ModelError ||
        error instanceof DomainError ||
        error instanceof RangeError
      )
        return undefined;
      throw error;
    }
  }

  private quoteCustomerAtoms(
    customer: EffectiveCustomerPrice,
    measurement: ReservationMeasurement,
    outputBound: ReservationOutputBound = this.request.outputBound,
  ) {
    const { state, snap } = this.request;
    return customer.customerSnapshot
      ? quoteSnapshotReservation(customer.customerSnapshot, measurement, outputBound).amount_atoms
      : state.quoteForPrice(
          snap.epoch,
          customer.price,
          measurement,
          outputBound,
          customer.cacheKey,
        );
  }

  quote(
    candidate: HydratedCandidate,
    customer: EffectiveCustomerPrice,
    measurement: ReservationMeasurement,
    outputBound: ReservationOutputBound = this.request.outputBound,
  ): AttemptQuote {
    const { state, snap } = this.request;
    const authorizedMeasurement = authorizeMeasurement(customer, measurement);
    const quoteSnapshot = (snapshot: NonNullable<EffectiveCustomerPrice["supplierSnapshot"]>) =>
      quoteSnapshotReservation(snapshot, authorizedMeasurement, outputBound).amount_atoms;
    let supplierAtoms = customer.supplierSnapshot
      ? quoteSnapshot(customer.supplierSnapshot)
      : state.quoteForPrice(snap.epoch, candidate.costPrice, authorizedMeasurement, outputBound);
    for (const snapshot of customer.supplierTierSnapshots?.values() ?? []) {
      const alternative = quoteSnapshot(snapshot);
      if (BigInt(alternative) > BigInt(supplierAtoms)) supplierAtoms = alternative;
    }
    return {
      candidate,
      customer,
      outputBound,
      customerAtoms: this.quoteCustomerAtoms(customer, authorizedMeasurement, outputBound),
      supplierAtoms,
    };
  }

  fallbackSubsidyUsed(currency: string): bigint {
    return this.subsidyByCurrency?.get(currency) ?? 0n;
  }

  recordFallbackSubsidy(currency: string, total: bigint): void {
    (this.subsidyByCurrency ??= new Map()).set(currency, total);
  }

  private holdExpiresAt(candidate: HydratedCandidate): string {
    const { deps, state, isStream, maxStreamDurationMs } = this.request;
    const effectiveAttemptMs = routeAttemptTimeoutMs(
      candidate.route.retry_policy,
      deps.config.attemptTimeoutMs,
      candidate.channel.routing_policy,
    );
    return state.cachedExpiresAt(
      Math.max(deps.config.holdTtlMs, effectiveAttemptMs + 30_000) +
        (isStream ? maxStreamDurationMs : 0),
    );
  }

  private recordFundingDenial(
    quote: AttemptQuote,
    funding: SupplierFundingObservation | undefined,
  ) {
    if (!funding) return;
    const { accountId, currency } = fundingScope(quote);
    this.request.deps.cluster.supplierFunding.record({
      kind: "denied",
      account_id: accountId,
      currency,
      channel_id: quote.candidate.channel.id,
      ...funding,
      expires_at_epoch_ms:
        Date.now() + fundingCooldownMsFor(quote.candidate.channel.routing_policy),
    });
  }

  async acquire(
    attemptId: string,
    quote: AttemptQuote,
    idempotency: RequestIdentity | null,
    clampToBudget?: AcquireHoldInput["clamp_to_budget"],
  ) {
    const { deps, requestId, operation, billingAccount, key, model } = this.request;
    const { candidate, customer, customerAtoms, supplierAtoms } = quote;
    const usageAuthorization = authorizationForPrice(
      customer,
      candidate.costPrice,
      typeof quote.outputBound === "number" && isConversationalOperation(operation)
        ? String(quote.outputBound)
        : undefined,
    );
    let clampedSupplierAtoms: string | undefined;
    const trackedClamp: AcquireHoldInput["clamp_to_budget"] = clampToBudget
      ? (maxCustomerAtoms) => {
          const res = clampToBudget(maxCustomerAtoms);
          if (res?.clamped) clampedSupplierAtoms = res.supplier_atoms;
          return res;
        }
      : undefined;
    const { accountId, currency } = fundingScope(quote);
    const hint = deps.cluster.supplierFunding.hint(accountId, currency, supplierAtoms);
    const result = await deps.ledger.acquireHold({
      request_id: requestId,
      attempt_id: attemptId,
      usage_authorization: usageAuthorization,
      billing_account_id: billingAccount.id,
      api_key_id: key.id,
      pricing_override_id: customer.overrideId,
      discount_numerator: customer.discountNumerator,
      discount_denominator: customer.discountDenominator,
      currency: billingAccount.currency,
      operation,
      model: model.name,
      idempotency_key: idempotency?.key ?? null,
      fingerprint: idempotency?.fingerprint ?? "",
      customer_atoms: customerAtoms,
      supplier_account_id: accountId,
      supplier_cost_version_id: customer.supplierSnapshot?.rate_card_id ?? candidate.costPrice.id,
      customer_price_version_id: customer.customerSnapshot?.rate_card_id ?? customer.price.id,
      ...(customer.customerSnapshot
        ? { customer_pricing_snapshot: customer.customerSnapshot }
        : {}),
      ...(customer.supplierSnapshot
        ? { supplier_pricing_snapshot: customer.supplierSnapshot }
        : {}),
      supplier_channel_id: candidate.channel.id,
      supplier_currency: currency,
      supplier_atoms: supplierAtoms,
      ...(hint && { supplier_funding_hint: hint }),
      expires_at: this.holdExpiresAt(candidate),
      ...(trackedClamp ? { clamp_to_budget: trackedClamp } : {}),
    });
    if (result.ok && !result.replayed) {
      if (
        hint &&
        result.funding_revision &&
        BigInt(result.funding_revision) > BigInt(hint.revision)
      ) {
        deps.cluster.supplierFunding.apply({
          kind: "recharged",
          account_id: accountId,
          currency,
          revision: result.funding_revision,
        });
      }
      this.acquired = true;
      this.hold = "held";
      this.heldModel = model.name;
      this.heldAttemptId = attemptId;
      this.heldAttemptDisposition = "not_sent";
      this.heldCustomerAtoms = BigInt(result.held_atoms);
      this.heldSupplierAtoms = BigInt(
        result.effective_output_bound !== undefined && clampedSupplierAtoms
          ? clampedSupplierAtoms
          : supplierAtoms,
      );
    }
    if (!result.ok && result.code === "supplier_insufficient_balance")
      this.recordFundingDenial(quote, result.funding);
    return result;
  }

  get hasAcquiredHold(): boolean {
    return this.acquired;
  }

  get isSettled(): boolean {
    return this.hold === "settled";
  }

  get heldLimits(): { customerAtoms: bigint; supplierAtoms: bigint } {
    return {
      customerAtoms: this.heldCustomerAtoms,
      supplierAtoms: this.heldSupplierAtoms,
    };
  }

  async switchSupplier(
    previous: { attemptId: string; outcome: AttemptOutcome },
    nextAttemptId: string,
    quote: AttemptQuote,
    clampToBudget?: AcquireHoldInput["clamp_to_budget"],
  ) {
    const { deps, requestId, model, operation } = this.request;
    const { candidate, customer, customerAtoms, supplierAtoms } = quote;
    const usageAuthorization = authorizationForPrice(
      customer,
      candidate.costPrice,
      typeof quote.outputBound === "number" && isConversationalOperation(operation)
        ? String(quote.outputBound)
        : undefined,
    );
    const switchingModel = this.heldModel !== model.name;
    const providerRequestId = this.providerRequestIds?.get(previous.attemptId);
    const diagnostics = this.telemetry.attemptSnapshot(previous.attemptId);
    let clampedSupplierAtoms: string | undefined;
    const trackedClamp: AcquireHoldInput["clamp_to_budget"] = clampToBudget
      ? (maxCustomerAtoms) => {
          const res = clampToBudget(maxCustomerAtoms);
          if (res?.clamped) clampedSupplierAtoms = res.supplier_atoms;
          return res;
        }
      : undefined;
    const { accountId, currency } = fundingScope(quote);
    const result = await deps.ledger.switchSupplierAttempt({
      request_id: requestId,
      failed_attempt_id: previous.attemptId,
      failed_outcome: previous.outcome,
      ...(diagnostics && { failed_diagnostics: diagnostics }),
      next_attempt_id: nextAttemptId,
      next_usage_authorization: usageAuthorization,
      ...(switchingModel ? { next_model: model.name } : {}),
      next_account_id: accountId,
      next_channel_id: candidate.channel.id,
      next_currency: currency,
      next_supplier_atoms: supplierAtoms,
      next_supplier_cost_version_id:
        customer.supplierSnapshot?.rate_card_id ?? candidate.costPrice.id,
      next_customer_price_version_id: customer.customerSnapshot?.rate_card_id ?? customer.price.id,
      next_customer_price_adjustment: {
        override_id: customer.overrideId,
        discount_numerator: customer.discountNumerator,
        discount_denominator: customer.discountDenominator,
      },
      ...(customer.customerSnapshot
        ? { next_customer_pricing_snapshot: customer.customerSnapshot }
        : {}),
      ...(customer.supplierSnapshot
        ? { next_supplier_pricing_snapshot: customer.supplierSnapshot }
        : {}),
      expires_at: this.holdExpiresAt(candidate),
      ...(providerRequestId ? { failed_provider_request_id: providerRequestId } : {}),
      ...(switchingModel || BigInt(customerAtoms) > this.heldCustomerAtoms
        ? { required_customer_atoms: customerAtoms }
        : {}),
      ...(trackedClamp ? { clamp_to_budget: trackedClamp } : {}),
    });
    if (result.ok) {
      this.heldModel = model.name;
      this.heldAttemptId = nextAttemptId;
      this.heldAttemptDisposition = "not_sent";
      this.heldCustomerAtoms = BigInt(result.held_atoms);
      this.heldSupplierAtoms = BigInt(
        result.effective_output_bound !== undefined && clampedSupplierAtoms
          ? clampedSupplierAtoms
          : supplierAtoms,
      );
    }
    if (!result.ok && result.code === "supplier_insufficient_balance")
      this.recordFundingDenial(quote, result.funding);
    return result;
  }

  setDispatched(value: boolean): void {
    this.dispatched = value;
    if (value) this.heldAttemptDisposition = "at_risk";
  }

  noteRejectedAttempt(): void {
    this.heldAttemptDisposition = "rejected";
  }

  noteUnknownAttempt(): void {
    this._unknownAttempt = true;
    const reason = this.telemetry.reconciliationReason();
    this.pendingReason ??= reason;
    this.telemetry.observeAttempt({ reconciliation_reason: reason });
  }

  get unknownAttempt(): boolean {
    return this._unknownAttempt;
  }

  rememberProviderRequestId(attemptId: string, id: string): Promise<boolean> {
    (this.providerRequestIds ??= new Map()).set(attemptId, id);
    const write = this.request.deps.ledger
      .rememberProviderRequestId(this.request.requestId, attemptId, id)
      .then(
        () => true,
        () => false,
      );
    (this.providerRequestIdWrites ??= new Map()).set(attemptId, write);
    return write;
  }

  finishFailedRequest(): Promise<boolean> {
    return this.finalizeHold(this._unknownAttempt ? "unknown" : "release");
  }

  rejectOutstandingHold(): Promise<boolean> | undefined {
    if (this.hold === "held") {
      return this.finalizeHold(this.dispatched || this._unknownAttempt ? "unknown" : "release");
    }
  }

  bindSettlement(
    attemptId: string,
    candidate: HydratedCandidate,
    customer: EffectiveCustomerPrice,
    chars: number | undefined,
    pluginSignal: AbortSignal,
    conversationalStartedAt?: number,
    settleTokenQuota?: (actual: number) => Promise<void>,
  ) {
    return async (details: SettlementDetails): Promise<SettlementReceipt> => {
      const { c, deps, state, requestId, billingAccount, key } = this.request;
      const providerIdWrite = this.providerRequestIdWrites?.get(attemptId);
      const pendingProviderId =
        providerIdWrite && !(await providerIdWrite)
          ? this.providerRequestIds?.get(attemptId)
          : undefined;
      pluginSignal.throwIfAborted();
      if (!details.allowAfterClientAbort && c.req.raw.signal.aborted) {
        throw new GatewayError(499, "client_aborted", "Client disconnected");
      }
      const diagnostics = this.telemetry.attemptSnapshot(attemptId);
      const reportedOptions = diagnostics?.details.upstream_pricing_attributes;
      const toolCalls = diagnostics?.details.upstream_hosted_tool_calls;
      const toolLimit = customer.hostedToolLimits?.total;
      if (toolCalls !== undefined && toolLimit !== undefined && toolCalls > toolLimit) {
        this.telemetry.observeAttempt({ billing_usage: { status: "invalid" } });
        this.telemetry.observeGatewayError("usage_invalid", undefined, "settlement");
        await this.finalizeHold("unknown");
        throw new GatewayError(
          502,
          "usage_invalid",
          "Provider exceeded the authorized hosted tool call limit",
        );
      }
      if (hasMessagePricingMismatch(reportedOptions, customer.meteredAllowedAttributes)) {
        this.telemetry.observeGatewayError("upstream_fee_unconfirmed", undefined, "settlement");
        await this.finalizeHold("unknown");
        throw new GatewayError(
          502,
          "upstream_fee_unconfirmed",
          "Provider reported pricing options outside the frozen quote",
        );
      }
      const actualTier = diagnostics?.details.upstream_service_tier;
      const supplierSnapshot =
        (actualTier
          ? (customer.supplierTierSnapshots?.get(actualTier) ??
            customer.supplierTierSnapshots?.get(undefined))
          : undefined) ?? customer.supplierSnapshot;
      const input: CommitTerminalInput = {
        request_id: requestId,
        billing_account_id: billingAccount.id,
        selected_attempt_id: attemptId,
        channel_id: candidate.channel.id,
        billing_price_id: customer.customerSnapshot?.rate_card_id ?? customer.price.id,
        cost_version_id: supplierSnapshot?.rate_card_id ?? candidate.costPrice.id,
        api_key_id: key.id,
        pricing_override_id: customer.overrideId,
        discount_numerator: customer.discountNumerator,
        discount_denominator: customer.discountDenominator,
        billing_pricing: customer.customerSnapshot
          ? {
              currency: customer.customerSnapshot.currency,
              rates: customer.customerSnapshot.effective_card.rates,
            }
          : state.pricingOf(customer.price),
        billing_basis: customer.customerSnapshot?.basis ?? customer.price.basis,
        supplier_basis: supplierSnapshot?.basis ?? candidate.costPrice.basis,
        supplier_pricing: supplierSnapshot
          ? {
              currency: supplierSnapshot.currency,
              rates: supplierSnapshot.effective_card.rates,
            }
          : state.pricingOf(candidate.costPrice),
        supplier_currency: supplierSnapshot?.currency ?? candidate.costPrice.currency,
        ...(customer.customerSnapshot
          ? { customer_pricing_snapshot: customer.customerSnapshot }
          : {}),
        ...(supplierSnapshot ? { supplier_pricing_snapshot: supplierSnapshot } : {}),
        usage: details.usage,
      };
      if (pendingProviderId !== undefined) input.provider_request_id = pendingProviderId;
      if (chars !== undefined) input.input_characters = String(chars);
      if (details.plugin_audit !== undefined) input.plugin_audit = details.plugin_audit;
      if (details.charge_policy !== undefined) input.charge_policy = details.charge_policy;
      if (details.moderation_blocked !== undefined)
        input.moderation_blocked = details.moderation_blocked;
      if (diagnostics) input.diagnostics = diagnostics;
      if (details.async_task !== undefined) {
        input.async_task = {
          id: `vid_${fastUuid().replaceAll("-", "")}`,
          ...details.async_task,
          upstream_connection: {
            base_url: candidate.channel.base_url,
            secret_ciphertext: candidate.channel.secret_ciphertext,
            adapter_config: candidate.channel.adapter_config,
          },
        };
      }
      const observedAt = conversationalStartedAt === undefined ? undefined : performance.now();
      const result = await deps.ledger.commitTerminal(input).catch(() => null);
      if (
        result?.ok === false &&
        (result.code === "invalid_upstream_usage" || result.code === "usage_alias_conflict")
      ) {
        this.telemetry.noteRoutingInvalidUsage();
        this.telemetry.observeAttempt({
          billing_usage: {
            status: result.code === "usage_alias_conflict" ? "conflict" : "invalid",
          },
        });
        this.telemetry.observeGatewayError(result.code, undefined, "settlement");
        throw new GatewayError(502, result.code, result.message);
      }
      if (!result?.ok) {
        deps.metrics.ledgerCommitFailures++;
        this.telemetry.observeGatewayError(
          "ledger_commit_failed",
          "Ledger could not confirm settlement",
          "settlement",
        );
        throw new GatewayError(503, "ledger_commit_failed", "Ledger could not confirm settlement");
      }
      this.hold = "settled";
      const { usage } = details;
      if (
        settleTokenQuota &&
        usage.input_tokens !== undefined &&
        usage.output_tokens !== undefined &&
        diagnostics?.details.billing_usage?.source !== "estimated" &&
        diagnostics?.details.billing_usage?.source !== "observed_partial"
      ) {
        const writes =
          usage.cache_write_tokens === undefined
            ? BigInt(usage.cache_write_5m_tokens ?? "0") +
              BigInt(usage.cache_write_1h_tokens ?? "0")
            : BigInt(usage.cache_write_tokens);
        const actual =
          BigInt(usage.input_tokens) +
          BigInt(usage.cached_input_tokens ?? "0") +
          writes +
          BigInt(usage.output_tokens);
        if (actual <= BigInt(Number.MAX_SAFE_INTEGER)) await settleTokenQuota(Number(actual));
      }
      if (observedAt !== undefined && conversationalStartedAt !== undefined) {
        const { model, operation } = this.request;
        state.recordProviderThroughput(
          model.name,
          operation,
          candidate.channel.id,
          Number(details.usage.output_tokens),
          observedAt - conversationalStartedAt,
          observedAt,
        );
      }
      this.telemetry.observeRoutingSettledUsage(details.usage.output_tokens);
      this.telemetry.requestTrace?.recordSettlement(attemptId);
      return result;
    };
  }
}

export function createInferenceAccounting(
  request: InferenceRequest,
  telemetry: InferenceTelemetry,
): InferenceAccounting {
  return new InferenceAccounting(request, telemetry);
}
