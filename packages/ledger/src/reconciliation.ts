import { lockSupplierFunding, restoreSupplierCoverage } from "./supplier-coverage.ts";
import {
  allSupplierAttemptsKnown,
  decodeSupplierHolds,
  readSupplierAttemptFunding,
  readSupplierReserves,
  supplierCellBacked,
} from "./supplier-reservations.ts";
import {
  confirmSupplierOverrun,
  findSupplierAttempt,
  settleSupplierAttempt,
} from "./supplier-overrun.ts";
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
import {
  parseAtoms,
  insertJournalLines,
  flushDirtyCells,
  isolateSupplierAccounts,
  cellKey,
  withPgConcurrencyRetry,
} from "./funds.ts";
import { notifyHoldRelease, releaseHoldInTx } from "./hold-transitions.ts";
import { hasBlockingReconciliationReceipt } from "./settlement-direct-state.ts";
import { applyDirectSettlements } from "./settlement-direct.ts";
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

async function recordResolution(tx: SQL, input: ResolveRequestInput): Promise<void> {
  const billingPriceId = input.action === "SETTLE" ? (input.billing_price_id ?? null) : null;
  const usage = input.action === "SETTLE" ? (input.usage ?? {}) : {};
  await tx`
    INSERT INTO public.billing_resolutions (id, request_id, action, billing_price_id, usage, reason, actor)
    VALUES (${crypto.randomUUID()}, ${input.request_id}, ${input.action}, ${billingPriceId},
      ${usage}::jsonb, ${input.reason}, ${input.actor})
  `;
}

export async function resolveSupplierAttemptInTx(
  tx: SQL,
  input: Exclude<ResolveSupplierAttemptInput, { action: "CONFIRM_OVERRUN" }>,
): Promise<ResolveSupplierAttemptResult> {
  const cost = input.action === "SETTLE" ? parseAtoms(input.supplier_cost_atoms) : 0n;
  if (cost === null) return { ok: false, code: "invalid_supplier_cost" };
  const state = input.action === "SETTLE" ? "SETTLED" : "RELEASED";
  const [hold] = await tx`
      SELECT supplier_holds::text, supplier_lease_id, state FROM public.billing_holds
      WHERE request_id = ${input.request_id} FOR NO KEY UPDATE
    `;
  const attempts = hold ? decodeSupplierHolds(hold.supplier_holds) : [];
  const attempt = findSupplierAttempt(attempts, input.attempt_id);
  if (!attempt) return { ok: false, code: "supplier_attempt_not_found" };
  if (!allSupplierAttemptsKnown(attempts)) return { ok: false, code: "supplier_attempt_conflict" };
  if (attempt.resolution) {
    if (
      attempt.resolution.action === input.action &&
      attempt.resolution.evidence_ref === input.evidence_ref &&
      attempt.resolution.supplier_cost_atoms === cost.toString()
    )
      return { ok: true, replayed: true, state };
    return { ok: false, code: "supplier_attempt_conflict" };
  }
  if (
    (attempt.state !== "UNKNOWN" && !(hold!.state === "UNKNOWN" && attempt.state === "HELD")) ||
    hold!.state === "HELD" ||
    hold!.supplier_lease_id
  ) {
    return { ok: false, code: "supplier_attempt_conflict" };
  }
  const claim = readSupplierAttemptFunding(attempt);
  if (!claim) return { ok: false, code: "supplier_attempt_conflict" };
  await tx`
      SELECT id FROM public.upstream_accounts
      WHERE id = ${claim.account_id}
      FOR NO KEY UPDATE
    `;
  const { roots, cells } = await lockSupplierFunding(tx, [claim]);
  const cell = cells.find((row) => row.cell === claim.cell);
  const required = (await readSupplierReserves(tx, [claim])).get(
    cellKey(claim.account_id, claim.currency, claim.cell),
  );
  if (!cell || !supplierCellBacked(cell.reserved_atoms, required))
    return { ok: false, code: "supplier_attempt_conflict" };
  cell.reserved_atoms -= claim.atoms;
  cell.balance_atoms -= cost;
  cell.spent_atoms += cost;
  cell.revision += 1n;
  cell.dirty = true;
  const underfundedAccounts =
    cell.balance_atoms < cell.reserved_atoms ? await restoreSupplierCoverage(tx, roots, cells) : [];
  await flushDirtyCells(tx, cells);
  await isolateSupplierAccounts(tx, underfundedAccounts);
  if (cost > 0n) {
    const journal = {
      journal_id: crypto.randomUUID(),
      side: "SUPPLIER",
      entity_id: attempt.account_id,
      request_id: input.request_id,
      reference: `supplier_attempt_resolution:${attempt.attempt_id}`,
      kind: "SUPPLIER_COST",
      currency: attempt.currency,
    } as const;
    await insertJournalLines(tx, [
      { ...journal, ordinal: 0, account: "upstream:available", atoms: -cost },
      { ...journal, ordinal: 1, account: "upstream:expense", atoms: cost },
    ]);
  }
  Object.assign(attempt, state === "SETTLED" ? settleSupplierAttempt(attempt, cost) : { state });
  attempt.resolution = {
    action: input.action,
    supplier_cost_atoms: cost.toString(),
    evidence_ref: input.evidence_ref,
    reason: input.reason,
    actor: input.actor,
  };
  await tx`
      UPDATE public.billing_holds SET supplier_holds = ${attempts}::jsonb
      WHERE request_id = ${input.request_id}
    `;
  return { ok: true, replayed: false, state };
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
        if (input.action === "CONFIRM_OVERRUN")
          return confirmSupplierOverrun(tx, input, adjustSupplierBalanceInTx);
        await tx`SELECT request_id FROM public.billing_holds
          WHERE request_id=${input.request_id} FOR NO KEY UPDATE`;
        const [pending] = await tx`SELECT 1 FROM public.billing_reconciliation_receipts
          WHERE request_id=${input.request_id} AND attempt_id=${input.attempt_id}
            AND state<>'DISMISSED'
            AND (state<>'APPLIED' OR (verdict='FINAL' AND ${input.action}='RELEASE'))`;
        if (pending) return { ok: false, code: "supplier_attempt_conflict" };
        return resolveSupplierAttemptInTx(tx, input);
      });
    },

    async resolveRequest(
      input: ResolveRequestInput,
    ): Promise<{ replayed: boolean; state: string }> {
      const settled = await withPgConcurrencyRetry(() =>
        db.begin(async (tx) => {
          const [hold] = await tx`
          SELECT state, supplier_holds::text, pricing_override_id, discount_numerator::text, discount_denominator::text, created_at
          FROM public.billing_holds
          WHERE request_id = ${input.request_id} FOR NO KEY UPDATE
        `;
          if (!hold) throw new Error("Billing hold not found");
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
          if (await hasBlockingReconciliationReceipt(tx, input.request_id, attempts, input.action))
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
          const sh = attempts.findLast((attempt) => attempt?.state !== "RELEASED");
          if (!sh) throw new Error("No unresolved supplier attempt");
          if (
            (sh.customer_price_version_id || sh.customer_pricing_snapshot) &&
            sh.customer_price_version_id !== String(pr.id) &&
            sh.customer_pricing_snapshot?.rate_card_id !== String(pr.id)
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
            input.supplier_cost_version_id !== sh.cost_version_id
          ) {
            throw new Error("Supplier price version conflicts with the recorded attempt");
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
          const results: CommitTerminalResult[] = [];
          const detached = await applyDirectSettlements(
            tx,
            [{ index: 0, item, source: "manual" }],
            results,
            true,
          );
          const commit = results[0]!;
          if (!commit.ok) throw new Error(commit.message);
          await recordResolution(tx, input);
          return { kind: "settle" as const, state: commit.outcome, detached };
        }),
      );
      if (settled.kind === "release") {
        notifyHoldRelease(notifyDetachedLocal, input.request_id, settled.release);
      } else if (settled.kind === "settle") {
        for (const d of settled.detached) {
          notifyDetachedLocal(d.requestId, d.wlId, d.heldCust, d.slId, d.supAtoms);
        }
        notifyDetachedLocal(input.request_id, null, 0n, null, 0n);
      }
      return { replayed: settled.kind === "replay", state: settled.state };
    },
  };
}
