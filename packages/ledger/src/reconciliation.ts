import { checkMeteringResolution, saveMeteringResolution } from "./metering-resolution.ts";
import { canonical, hasCompleteSnapshotUsage } from "@gateway/kernel";
import { completeFlatReceiptUsage, receiptUsageAuthorized } from "./reconciliation-usage.ts";
import { resolveSupplierAttemptInTx } from "./supplier-attempt-resolution.ts";
import { refundChargeInTransaction } from "./wallet-operations.ts";
import {
  allSupplierAttemptsKnown,
  decodeSupplierHolds,
  manualSettlementAttempt,
} from "./supplier-reservations.ts";
import { confirmSupplierOverrun } from "./supplier-overrun.ts";
import { adjustSupplierBalanceInTx } from "./supplier-funds.ts";
import type { SQL } from "bun";
import {
  DomainError,
  formatRational,
  parseRational,
  type Pricing,
  type PricingSpec,
} from "@gateway/kernel";
import type {
  CommitTerminalInput,
  CommitTerminalResult,
  PriceBasis,
  ResolveRequestInput,
  ResolveSupplierAttemptInput,
  ResolveSupplierAttemptResult,
} from "./types.ts";
import { hasPricingSpec, rateCardFromPriceVersion } from "./catalog-pricing.ts";
import { parseAtoms, withPgConcurrencyRetry } from "./funds.ts";
import { notifyHoldRelease, releaseHoldInTx } from "./hold-release.ts";
import { hasBlockingReconciliationReceipt } from "./settlement-direct-state.ts";
import { samePriceVersion } from "./settlement-pricing.ts";
import { applyReviewedSettlement } from "./settlement-dispatch.ts";
import type { LeaseManager } from "./lease-manager.ts";

function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

export function scalePricingRates(
  rates: Pricing["rates"],
  numStr: string | null,
  denStr: string | null,
): Pricing["rates"] {
  if (!numStr || !denStr) return rates;
  const num = parseAtoms(numStr);
  const den = parseAtoms(denStr);
  if (num === null || den === null || num <= 0n || den <= 0n) return rates;
  const out: Record<string, { numerator: string; denominator: string }> = {};
  for (const [metric, rate] of Object.entries(rates)) {
    if (!rate) continue;
    const rn = BigInt(rate.numerator) * num;
    const rd = BigInt(rate.denominator) * den;
    const g = gcdBigInt(rn, rd);
    out[metric] = { numerator: (rn / g).toString(), denominator: (rd / g).toString() };
  }
  return out as Pricing["rates"];
}

async function closeDeliveryReview(tx: SQL, input: ResolveRequestInput) {
  await tx`UPDATE public.billing_holds SET delivery_review=delivery_review || jsonb_build_object(
    'decision',${input.action}::text,'actor',${input.actor}::text,'explanation',${input.reason}::text,'reviewed_at',now()
  ) WHERE request_id=${input.request_id}`;
}

async function recordResolution(tx: SQL, input: ResolveRequestInput): Promise<void> {
  const billingPriceId = input.action === "SETTLE" ? (input.billing_price_id ?? null) : null;
  const usage = input.action === "SETTLE" ? (input.usage ?? {}) : {};
  await tx`
    INSERT INTO public.billing_resolutions (id, request_id, action, billing_price_id, usage, reason, actor)
    VALUES (${crypto.randomUUID()}, ${input.request_id}, ${input.action}, ${billingPriceId},
      ${usage}::jsonb, ${input.reason}, ${input.actor})
  `;
}

export function createReconciliation(
  db: SQL,
  notifyDetachedLocal: LeaseManager["notifyDetachedLocal"],
) {
  return {
    async resolveSupplierAttempt(
      input: ResolveSupplierAttemptInput,
    ): Promise<ResolveSupplierAttemptResult> {
      return db.begin(async (tx) => {
        const [hold] = await tx`SELECT metering_sequence,
          supplier_holds->-1->'usage_authorization' ? 'conversation_v1' AS conversation_settlement
          FROM public.billing_holds WHERE request_id=${input.request_id} FOR NO KEY UPDATE`;
        const conflict = { ok: false, code: "supplier_attempt_conflict" } as const;
        if (hold?.conversation_settlement) {
          try {
            const prior = await checkMeteringResolution(tx, input, Number(hold.metering_sequence));
            if (prior === "SETTLED" || prior === "RELEASED")
              return { ok: true, replayed: true, state: prior };
            if (prior !== undefined) return conflict;
          } catch (error) {
            if (error instanceof DomainError && error.code === "reconcile_required_conflict")
              return conflict;
            throw error;
          }
        } else if (input.operation_id || input.expected_sequence !== undefined) return conflict;
        const apply = async (): Promise<ResolveSupplierAttemptResult> => {
          if (input.action === "CONFIRM_OVERRUN")
            return confirmSupplierOverrun(tx, input, adjustSupplierBalanceInTx);
          const [pending] = await tx`SELECT 1 FROM public.billing_reconciliation_receipts
            WHERE request_id=${input.request_id} AND attempt_id=${input.attempt_id}
              AND state<>'DISMISSED'
              AND (state<>'APPLIED' OR (verdict='FINAL' AND ${input.action}='RELEASE'))`;
          if (pending) return conflict;
          return resolveSupplierAttemptInTx(tx, input);
        };
        const result = await apply();
        if (hold?.conversation_settlement && result.ok) {
          if (result.replayed) return conflict;
          await saveMeteringResolution(tx, input, result.state);
        }
        return result;
      });
    },

    async resolveRequest(
      input: ResolveRequestInput,
    ): Promise<{ replayed: boolean; state: string }> {
      const settled = await withPgConcurrencyRetry(() =>
        db.begin(async (tx) => {
          const [hold] = await tx`
          SELECT state, delivery_review, delivery_confirmation_due_at, metering_sequence,
          supplier_holds->-1->'usage_authorization' ? 'conversation_v1' AS conversation_settlement, customer_deadline_at<=clock_timestamp() AS expired, supplier_holds::text, pricing_override_id, discount_numerator::text, discount_denominator::text, created_at
          FROM public.billing_holds
          WHERE request_id = ${input.request_id} FOR NO KEY UPDATE
        `;
          if (!hold) {
            if (input.action !== "OPEN_REVIEW") throw new Error("Billing hold not found");
            if (
              input.scope ||
              input.operation_id ||
              input.expected_sequence !== undefined ||
              input.evidence_ref
            ) {
              throw new DomainError(
                "reconcile_required_conflict",
                "This request uses the original resolution contract",
              );
            }
            if (
              !input.reason.trim() ||
              input.usage ||
              input.billing_price_id ||
              input.supplier_cost_atoms !== undefined ||
              input.supplier_cost_version_id
            ) {
              throw new DomainError(
                "reconcile_required_conflict",
                "Expected a charged request and a delivery report only",
              );
            }
            const [charge] = await tx`
              SELECT request_id FROM public.billing_charges WHERE request_id = ${input.request_id} LIMIT 1
            `;
            if (!charge) throw new Error("Billing hold not found");
            const [opened] = await tx<{ opened: boolean }[]>`
              SELECT public.open_settled_delivery_review(
                ${input.request_id}::uuid,
                jsonb_build_object(
                  'reason', 'UNCONFIRMED',
                  'report', jsonb_build_object(
                    'actor', ${input.actor}::text,
                    'reason', ${input.reason}::text,
                    'reported_at', now()
                  )
                )
              ) AS opened
            `;
            if (opened?.opened) return { kind: "review" as const, state: "SETTLED" };
            const [concurrent] = await tx`
              SELECT delivery_review FROM public.billing_holds WHERE request_id = ${input.request_id} LIMIT 1
            `;
            if (
              concurrent?.delivery_review?.report?.actor === input.actor &&
              concurrent.delivery_review.report.reason === input.reason
            ) {
              return { kind: "replay" as const, state: "SETTLED" };
            }
            throw new DomainError(
              "reconcile_required_conflict",
              "Delivery review already exists or is unavailable",
            );
          }
          if (hold.conversation_settlement) {
            const prior = await checkMeteringResolution(tx, input, Number(hold.metering_sequence));
            if (prior !== undefined) return { kind: "replay" as const, state: prior };
          } else if (
            input.scope ||
            input.operation_id ||
            input.expected_sequence !== undefined ||
            input.evidence_ref
          ) {
            throw new DomainError(
              "reconcile_required_conflict",
              "This request uses the original resolution contract",
            );
          }
          if (hold.delivery_confirmation_due_at || (hold.state === "UNKNOWN" && hold.expired))
            throw new DomainError(
              "reconcile_required_conflict",
              "Pending delivery or expired customer authorization",
            );
          const execute = async () => {
            const review = hold.delivery_review;
            if (input.action === "OPEN_REVIEW") {
              if (
                hold.state !== "SETTLED" ||
                !input.reason.trim() ||
                input.usage ||
                input.billing_price_id ||
                input.supplier_cost_atoms !== undefined ||
                input.supplier_cost_version_id
              )
                throw new DomainError(
                  "reconcile_required_conflict",
                  "Expected a charged request and a delivery report only",
                );
              if (review?.report?.actor === input.actor && review.report.reason === input.reason)
                return { kind: "replay" as const, state: "SETTLED" };
              const [opened] =
                await tx`UPDATE public.billing_holds h SET delivery_review=jsonb_build_object(
              'reason','UNCONFIRMED','report',jsonb_build_object(
                'actor',${input.actor}::text,'reason',${input.reason}::text,'reported_at',now()))
              WHERE h.request_id=${input.request_id} AND h.delivery_review IS NULL AND h.operation<>'videos'
                AND EXISTS (SELECT 1 FROM public.billing_charges c WHERE c.request_id=h.request_id
                  AND c.outcome<>'MODERATION_BLOCKED') RETURNING h.request_id`;
              if (!opened)
                throw new DomainError(
                  "reconcile_required_conflict",
                  "Delivery review already exists or is unavailable",
                );
              return { kind: "review" as const, state: "SETTLED" };
            }
            if (review?.decision) {
              if (review.decision !== input.action)
                throw new DomainError(
                  "reconcile_required_conflict",
                  "Delivery review already decided",
                );
              if (input.action === "SETTLE") {
                const [original] = await tx`
                  SELECT r.usage, r.billing_price_id, c.cost_version_id, c.supplier_cost_atoms::text
                  FROM public.billing_resolutions r JOIN public.billing_charges c USING (request_id)
                  WHERE r.request_id=${input.request_id}
                `;
                if (
                  !original ||
                  canonical(original.usage) !== canonical(input.usage ?? {}) ||
                  !samePriceVersion(original.billing_price_id, input.billing_price_id) ||
                  (input.supplier_cost_version_id !== undefined &&
                    !samePriceVersion(original.cost_version_id, input.supplier_cost_version_id)) ||
                  original.supplier_cost_atoms !== input.supplier_cost_atoms
                )
                  throw new DomainError(
                    "reconcile_required_conflict",
                    "Settlement differs from the original review",
                  );
              }
              return {
                kind: "replay" as const,
                state: input.action === "SETTLE" ? "UNKNOWN_RESOLVED" : String(hold.state),
              };
            }
            if (input.action === "CONFIRM_CHARGE" || input.action === "REFUND_REMAINDER") {
              if (
                !review ||
                hold.state !== "SETTLED" ||
                input.usage ||
                input.billing_price_id ||
                input.supplier_cost_atoms !== undefined ||
                input.supplier_cost_version_id
              )
                throw new DomainError(
                  "reconcile_required_conflict",
                  "Expected a charged request awaiting delivery review",
                );
              const [charge] =
                await tx`SELECT id FROM public.billing_charges WHERE request_id=${input.request_id}`;
              if (!charge) throw new Error("Charge not found");
              if (input.action === "REFUND_REMAINDER") {
                await refundChargeInTransaction(tx, {
                  charge_id: String(charge.id),
                  external_ref: "delivery:" + input.request_id.toLowerCase(),
                  reason: input.reason,
                });
              }
              await closeDeliveryReview(tx, input);
              return { kind: "review" as const, state: "SETTLED" };
            }
            const [existing] = await tx`
          SELECT action FROM public.billing_resolutions WHERE request_id = ${input.request_id}
        `;
            if (existing) {
              return {
                kind: "replay" as const,
                state: existing.action === "RELEASE" ? "RELEASED" : "UNKNOWN_RESOLVED",
              };
            }
            if (hold.state === "HELD") {
              throw new DomainError(
                "reconcile_required_conflict",
                "Active billing hold cannot be resolved manually",
              );
            }
            if (hold.state !== "UNKNOWN") {
              throw new Error(`Hold already finalized in state ${hold.state}`);
            }
            const attempts = decodeSupplierHolds(hold.supplier_holds);
            if (
              (hold.conversation_settlement ? input.scope === "CUSTOMER" : review) &&
              input.action === "RELEASE"
            ) {
              const release = await releaseHoldInTx(tx, input.request_id, "CUSTOMER");
              if (!release.released) throw new Error("Failed to release customer billing hold");
              await recordResolution(tx, input);
              if (review) await closeDeliveryReview(tx, input);
              return { kind: "release" as const, state: "RELEASED", release };
            }
            if (
              await hasBlockingReconciliationReceipt(tx, input.request_id, attempts, input.action)
            )
              throw new Error("Request already has a reconciliation receipt");

            if (input.action === "RELEASE") {
              const release = await releaseHoldInTx(tx, input.request_id);
              if (!release.released) throw new Error("Failed to release billing hold");
              await recordResolution(tx, input);
              return { kind: "release" as const, state: "RELEASED", release };
            }

            if (!input.billing_price_id) throw new Error("billing_price_id required for SETTLE");
            if (input.supplier_cost_atoms === undefined)
              throw new Error("supplier_cost_atoms required for SETTLE");
            const [pr] = await tx`
        SELECT id, currency, basis, rates, ceilings, pricing_spec, source_digest FROM public.price_versions
        WHERE id = ${input.billing_price_id} AND side = 'CUSTOMER'
      `;
            if (!pr) throw new Error("Customer price version not found");
            if (!allSupplierAttemptsKnown(attempts))
              throw new Error("No unresolved supplier attempt");
            const sh = manualSettlementAttempt(attempts);
            if (hold.conversation_settlement && sh?.state === "RELEASED")
              throw new DomainError(
                "reconcile_required_conflict",
                "Cannot substitute a prior supplier for a released delivery attempt",
              );
            if (!sh) throw new Error("No unresolved supplier attempt");
            if (
              (sh.customer_price_version_id || sh.customer_pricing_snapshot) &&
              !samePriceVersion(sh.customer_price_version_id, pr.id) &&
              !samePriceVersion(sh.customer_pricing_snapshot?.rate_card_id, pr.id)
            ) {
              throw new DomainError(
                "reconcile_required_conflict",
                "Customer price version conflicts with the recorded attempt",
              );
            }
            const effectiveBasis = sh.customer_pricing_snapshot
              ? sh.customer_pricing_snapshot.basis
              : (pr.basis as CommitTerminalInput["billing_basis"]);
            if (effectiveBasis === "PROVIDER_USAGE" && !input.usage) {
              throw new Error("Verified usage required for provider-usage settlement");
            }
            if (effectiveBasis === "INPUT_CHARACTERS" && input.usage?.characters === undefined) {
              throw new Error("Verified character usage required for input-character settlement");
            }
            if (
              input.supplier_cost_version_id &&
              sh.cost_version_id &&
              !samePriceVersion(input.supplier_cost_version_id, sh.cost_version_id)
            ) {
              throw new DomainError(
                "reconcile_required_conflict",
                "Supplier price version conflicts with the recorded attempt",
              );
            }
            const costVersionId = sh.cost_version_id ?? input.supplier_cost_version_id;
            if (!costVersionId)
              throw new Error("supplier_cost_version_id required for a historical hold");
            const allowedSupplierCurrencies = sh.supplier_pricing_snapshot
              ? [...new Set([sh.currency, sh.supplier_pricing_snapshot.base_currency])]
              : [sh.currency];
            const [supplierPrice] = await tx`
        SELECT currency, basis, rates FROM public.price_versions
        WHERE id = ${costVersionId} AND side = 'SUPPLIER' AND currency = ANY(${allowedSupplierCurrencies}::text[])
      `;
            if (!supplierPrice)
              throw new Error("Supplier price version not found for attempt currency");
            const adjustment = sh.customer_price_adjustment;
            const effectiveOverrideId =
              adjustment !== undefined
                ? adjustment.override_id
                : hold.pricing_override_id
                  ? String(hold.pricing_override_id)
                  : null;
            const effectiveDiscNum =
              adjustment !== undefined
                ? adjustment.discount_numerator
                : hold.discount_numerator
                  ? String(hold.discount_numerator)
                  : null;
            const effectiveDiscDen =
              adjustment !== undefined
                ? adjustment.discount_denominator
                : hold.discount_denominator
                  ? String(hold.discount_denominator)
                  : null;
            const effectiveRates = scalePricingRates(
              pr.rates as Pricing["rates"],
              effectiveDiscNum,
              effectiveDiscDen,
            );
            let customerSnapshot = sh.customer_pricing_snapshot;
            const supplierSnapshot = sh.supplier_pricing_snapshot;
            const prSpec = (pr.pricing_spec ?? null) as PricingSpec | null;
            if (!customerSnapshot && prSpec?.matrix && prSpec.matrix.length > 0) {
              throw new Error(
                "Historical customer_pricing_snapshot is required to settle a matrix price version",
              );
            }
            if (!customerSnapshot && hasPricingSpec(prSpec)) {
              const card = rateCardFromPriceVersion({
                id: String(pr.id),
                side: "CUSTOMER",
                currency: String(pr.currency),
                basis: pr.basis as PriceBasis,
                rates: pr.rates as Pricing["rates"],
                ceilings: (pr.ceilings ?? {}) as Record<string, string>,
                pricing_spec: prSpec,
                source_digest: String(pr.source_digest),
              });
              const hasDisc =
                effectiveDiscNum !== null &&
                effectiveDiscDen !== null &&
                BigInt(effectiveDiscNum) > 0n &&
                BigInt(effectiveDiscDen) > 0n;
              const combined = hasDisc
                ? formatRational(
                    parseRational({ numerator: effectiveDiscNum!, denominator: effectiveDiscDen! }),
                  )
                : { numerator: "1", denominator: "1" };
              const ratedAt =
                hold.created_at instanceof Date
                  ? hold.created_at.toISOString()
                  : new Date(String(hold.created_at)).toISOString();
              customerSnapshot = {
                version: 1,
                rated_at: ratedAt,
                side: "CUSTOMER",
                currency: card.currency,
                base_currency: card.currency,
                rate_card_id: card.id,
                basis: card.basis,
                effective_card: card,
                matched_matrix_index: null,
                applied_modifiers: [],
                fx_version_id: null,
                fx_rate: null,
                combined_multiplier: combined,
              };
            }
            const item: CommitTerminalInput = {
              request_id: input.request_id,
              selected_attempt_id: sh.attempt_id,
              channel_id: sh.channel_id,
              billing_price_id: customerSnapshot ? customerSnapshot.rate_card_id : String(pr.id),
              cost_version_id: costVersionId,
              pricing_override_id: effectiveOverrideId,
              discount_numerator: effectiveDiscNum,
              discount_denominator: effectiveDiscDen,
              usage: input.usage ?? { requests: "1" },
              billing_pricing: {
                currency: customerSnapshot ? customerSnapshot.currency : String(pr.currency),
                rates: effectiveRates,
              },
              billing_basis: customerSnapshot
                ? customerSnapshot.basis
                : (pr.basis as CommitTerminalInput["billing_basis"]),
              ...(input.usage?.characters === undefined
                ? {}
                : { input_characters: input.usage.characters }),
              supplier_pricing: {
                currency: sh.currency,
                rates: supplierPrice.rates as Pricing["rates"],
              },
              supplier_currency: sh.currency,
              supplier_cost_atoms_override: input.supplier_cost_atoms,
              ...(customerSnapshot ? { customer_pricing_snapshot: customerSnapshot } : {}),
              ...(supplierSnapshot ? { supplier_pricing_snapshot: supplierSnapshot } : {}),
            };
            if (review || sh.usage_authorization?.cache_evidence === "required") {
              const [receipt] = await tx<{ usage: CommitTerminalInput["usage"] }[]>`
              SELECT customer_usage AS usage FROM public.billing_reconciliation_receipts
              WHERE request_id=${input.request_id} AND attempt_id=${sh.attempt_id}
                AND state='APPLIED' AND verdict='FINAL' AND result='supplier_settled'
                AND customer_usage IS NOT NULL`;
              const checked =
                customerSnapshot || effectiveBasis !== "PROVIDER_USAGE"
                  ? item.usage
                  : completeFlatReceiptUsage(item.usage, item.billing_pricing);
              if (
                !checked ||
                (customerSnapshot && !hasCompleteSnapshotUsage(customerSnapshot, checked)) ||
                (review?.usage && canonical(review.usage) !== canonical(item.usage)) ||
                (receipt &&
                  Object.entries(receipt.usage).some(
                    ([key, value]) => checked[key as keyof typeof checked] !== value,
                  )) ||
                (sh.usage_authorization &&
                  !(await receiptUsageAuthorized(
                    tx,
                    input.request_id,
                    sh.attempt_id,
                    checked,
                    sh.usage_authorization,
                    effectiveBasis === "PROVIDER_USAGE" || supplierPrice.basis === "PROVIDER_USAGE",
                  )))
              )
                throw new DomainError(
                  "reconcile_required_conflict",
                  "Usage does not match the evidence or frozen authorization",
                );
              item.usage = checked;
            }
            const results: CommitTerminalResult[] = [];
            const detached = await applyReviewedSettlement(tx, item, "manual", results);
            const commit = results[0]!;
            if (!commit.ok) throw new Error(commit.message);
            await recordResolution(tx, input);
            if (review) await closeDeliveryReview(tx, input);
            return { kind: "settle" as const, state: commit.outcome, detached };
          };
          const resolved = await execute();
          if (hold.conversation_settlement) {
            if (resolved.kind === "replay")
              throw new DomainError(
                "reconcile_required_conflict",
                "This decision has already been made",
              );
            await saveMeteringResolution(tx, input, resolved.state);
          }
          return resolved;
        }),
      );
      if (settled.kind === "release") {
        notifyHoldRelease(notifyDetachedLocal, input.request_id, settled.release);
      } else if (settled.kind === "settle") {
        for (const d of settled.detached) {
          notifyDetachedLocal(d.requestId, d.wlId, d.heldCust, d.slId, d.supAtoms, d.klId);
        }
        notifyDetachedLocal(input.request_id, null, 0n, null, 0n, null);
      }
      return { replayed: settled.kind === "replay", state: settled.state };
    },
  };
}
