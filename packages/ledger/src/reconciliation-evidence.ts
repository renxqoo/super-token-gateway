import { matchesDeliveryUsage } from "./metering-resolution.ts";
import { recoverUnconfirmedDeliveries } from "./conversation-delivery.ts";
import { createReconciliationCases } from "./reconciliation-cases.ts";
import type { SQL } from "bun";
import { canonical, hasCompleteSnapshotUsage, SERVICE_POINTS, type Pricing } from "@gateway/kernel";
import type { Usage } from "@gateway/ai/values";
import type {
  CommitTerminalInput,
  CommitTerminalResult,
  PriceBasis,
  ReconciliationPolicy,
  ReconciliationReceipt,
  SupplierHoldEntry,
} from "./types.ts";
import { notifyHoldRelease, releaseHoldInTx } from "./hold-release.ts";
import { HoldFundingError } from "./leases.ts";
import { applyReviewedSettlement } from "./settlement-dispatch.ts";
import { findSupplierAttempt } from "./supplier-overrun.ts";
import {
  allSupplierAttemptsKnown,
  decodeSupplierHolds,
  type StoredSupplierHoldEntry,
} from "./supplier-reservations.ts";
import { priceSettlement, samePriceVersion } from "./settlement-pricing.ts";
import {
  completeFlatReceiptUsage,
  hasValidPriceAdjustment,
  receiptUsageAuthorized,
} from "./reconciliation-usage.ts";
import { resolveSupplierAttemptInTx } from "./supplier-attempt-resolution.ts";
import { scalePricingRates } from "./reconciliation.ts";
import {
  createReconciliationDiscovery,
  discoverSupplierReceiptTarget,
  type SupplierReceiptScope,
  type SupplierReceiptTarget,
} from "./reconciliation-discovery.ts";
import type { LeaseManager } from "./lease-manager.ts";
import { postgresState, UUID_PATTERN, withPgConcurrencyRetry } from "./funds.ts";
import { createReconciliationReleases } from "./reconciliation-releases.ts";

const RECEIPT_CONSTRAINT_SQLSTATES = new Set(["22003", "23514", "23503", "22P02", "23505"]);

type ReceiptRow = {
  attempt_id: string;
  request_id: string;
  account_id: string;
  channel_id: string;
  currency: string;
  provider_request_id: string;
  evidence_ref: string;
  actor: string;
  identity_conflict: boolean;
  verdict: ReconciliationReceipt["verdict"];
  supplier_cost_atoms: string | null;
  customer_usage: Usage | null;
  state: "PENDING" | "APPLIED" | "REVIEW" | "DISMISSED";
};

type UnknownHold = {
  delivery_write: import("./types-reconciliation.ts").DeliveryWrite | null;
  expired: boolean;
  delivery_review: import("./types.ts").DeliveryReview | null;
  request_id: string;
  state: string;
  supplier_holds: StoredSupplierHoldEntry[];
  supplier_lease_id: string | null;
  wallet_lease_id: string | null;
  api_key_lease_id: string | null;
  enterprise_member_id: string | null;
  held_atoms: string;
};

type UnknownHoldRow = Omit<UnknownHold, "supplier_holds"> & { supplier_holds: string };

function identifiesAttempt(
  attempt: StoredSupplierHoldEntry | undefined,
  receipt: ReconciliationReceipt | ReceiptRow,
) {
  return (
    typeof attempt?.account_id === "string" &&
    typeof attempt.channel_id === "string" &&
    typeof attempt.currency === "string" &&
    attempt.account_id.toLowerCase() === receipt.account_id &&
    attempt.channel_id.toLowerCase() === receipt.channel_id &&
    attempt.currency === receipt.currency &&
    (attempt.provider_request_id === undefined ||
      attempt.provider_request_id === null ||
      attempt.provider_request_id === receipt.provider_request_id)
  );
}

async function settleAuthorizedCustomer(
  tx: Bun.TransactionSQL,
  hold: UnknownHold,
  attempt: StoredSupplierHoldEntry,
  evidence: ReceiptRow,
): Promise<string> {
  if (
    hold.state !== "UNKNOWN" ||
    hold.supplier_lease_id ||
    hold.wallet_lease_id ||
    hold.api_key_lease_id ||
    typeof attempt.customer_price_version_id !== "string" ||
    !UUID_PATTERN.test(attempt.customer_price_version_id) ||
    !hasValidPriceAdjustment(attempt.customer_price_adjustment) ||
    typeof attempt.cost_version_id !== "string" ||
    !UUID_PATTERN.test(attempt.cost_version_id) ||
    !evidence.customer_usage
  ) {
    return "customer_authorization_unavailable";
  }
  if (
    attempt.state === "SETTLED" &&
    (attempt.resolution?.action !== "SETTLE" ||
      attempt.resolution.evidence_ref !== evidence.evidence_ref ||
      attempt.resolution.supplier_cost_atoms !== evidence.supplier_cost_atoms)
  )
    return "supplier_settlement_mismatch";
  if (attempt.state === "RELEASED") return "customer_authorization_unavailable";
  const prices = await tx<
    { id: string; side: string; currency: string; basis: PriceBasis; rates: Pricing["rates"] }[]
  >`
    SELECT id, side, currency, basis, rates FROM public.price_versions
    WHERE id = ANY(${[attempt.customer_price_version_id, attempt.cost_version_id]}::uuid[])
  `;
  const customer = prices.find(
    (price) =>
      samePriceVersion(price.id, attempt.customer_price_version_id) && price.side === "CUSTOMER",
  );
  const supplier = prices.find(
    (price) =>
      samePriceVersion(price.id, attempt.cost_version_id) &&
      price.side === "SUPPLIER" &&
      (price.currency === attempt.currency ||
        (attempt.supplier_pricing_snapshot !== undefined &&
          attempt.supplier_pricing_snapshot !== null &&
          typeof attempt.supplier_pricing_snapshot === "object" &&
          price.currency === attempt.supplier_pricing_snapshot.base_currency)),
  );
  if (!customer || !supplier) return "historical_price_unavailable";
  const rawUsage = evidence.customer_usage;
  if (!matchesDeliveryUsage(hold.delivery_write, rawUsage)) return "customer_evidence_conflict";
  const adjustment = attempt.customer_price_adjustment;
  const customerSnapshot = attempt.customer_pricing_snapshot;
  const supplierSnapshot = attempt.supplier_pricing_snapshot;
  const effectiveBasis = customerSnapshot ? customerSnapshot.basis : customer.basis;
  const billingPricing = {
    currency: customerSnapshot?.currency ?? customer.currency,
    rates: scalePricingRates(
      customer.rates,
      adjustment.discount_numerator,
      adjustment.discount_denominator,
    ),
  };
  const usage =
    !customerSnapshot && effectiveBasis === "PROVIDER_USAGE"
      ? completeFlatReceiptUsage(rawUsage, billingPricing)
      : rawUsage;
  if (
    !usage ||
    (customerSnapshot && !hasCompleteSnapshotUsage(customerSnapshot, usage)) ||
    (effectiveBasis === "INPUT_CHARACTERS" && usage.characters === undefined)
  )
    return "incomplete_customer_usage";
  if (
    attempt.usage_authorization &&
    !(await receiptUsageAuthorized(
      tx,
      hold.request_id,
      attempt.attempt_id,
      usage,
      attempt.usage_authorization,
      effectiveBasis === "PROVIDER_USAGE" ||
        (supplierSnapshot?.basis ?? supplier.basis) === "PROVIDER_USAGE",
    ))
  )
    return "customer_authorization_exceeded";
  const item: CommitTerminalInput = {
    request_id: hold.request_id,
    selected_attempt_id: attempt.attempt_id,
    channel_id: attempt.channel_id,
    billing_price_id: customer.id,
    pricing_override_id: adjustment.override_id,
    discount_numerator: adjustment.discount_numerator,
    discount_denominator: adjustment.discount_denominator,
    cost_version_id: supplier.id,
    usage,
    billing_pricing: billingPricing,
    billing_basis: effectiveBasis,
    ...(usage.characters === undefined ? {} : { input_characters: usage.characters }),
    supplier_pricing: { currency: attempt.currency, rates: supplier.rates },
    supplier_currency: attempt.currency,
    supplier_cost_atoms_override: evidence.supplier_cost_atoms!,
    ...(customerSnapshot ? { customer_pricing_snapshot: customerSnapshot } : {}),
    ...(supplierSnapshot ? { supplier_pricing_snapshot: supplierSnapshot } : {}),
  };
  try {
    const { customerAtoms } = priceSettlement(item);
    if (
      !attempt.usage_authorization?.conversation_v1 &&
      !hold.enterprise_member_id &&
      item.billing_pricing.currency !== SERVICE_POINTS &&
      customerAtoms > BigInt(hold.held_atoms)
    )
      return "customer_authorization_exceeded";
  } catch {
    return "invalid_customer_usage";
  }
  const results: CommitTerminalResult[] = [];
  await applyReviewedSettlement(tx, item, "receipt", results);
  if (!results[0]?.ok) return "settlement_rejected";
  return "settled";
}

type ReceiptApplication = {
  result: string;
  release?: Awaited<ReturnType<typeof releaseHoldInTx>>;
};

async function applyReceipt(
  tx: Bun.TransactionSQL,
  hold: UnknownHold,
  evidence: ReceiptRow,
): Promise<ReceiptApplication> {
  const attempt = findSupplierAttempt(hold.supplier_holds, evidence.attempt_id);
  if (!attempt || !identifiesAttempt(attempt, evidence)) return { result: "identity_conflict" };
  const last = hold.supplier_holds.at(-1);
  const deliveryAttemptId =
    hold.delivery_write?.attempt_id ??
    (hold.delivery_review && last?.usage_authorization?.conversation_v1
      ? last.attempt_id
      : undefined);
  if (evidence.verdict === "NOT_EXECUTED" && deliveryAttemptId === evidence.attempt_id)
    return { result: "delivery_evidence_conflict" };
  if (!allSupplierAttemptsKnown(hold.supplier_holds))
    return { result: "supplier_attempt_conflict" };
  if (
    evidence.verdict === "FINAL" &&
    evidence.customer_usage &&
    !hold.delivery_review &&
    !hold.expired &&
    (!attempt.usage_authorization?.conversation_v1 ||
      hold.delivery_write?.write_result === "completed") &&
    hold.state === "UNKNOWN" &&
    last === attempt
  ) {
    return { result: await settleAuthorizedCustomer(tx, hold, attempt, evidence) };
  }
  const common = {
    request_id: hold.request_id,
    attempt_id: attempt.attempt_id,
    evidence_ref: evidence.evidence_ref,
    actor: evidence.actor,
    reason: "verified supplier receipt",
  };
  const releaseCustomer =
    evidence.verdict === "NOT_EXECUTED" &&
    deliveryAttemptId === undefined &&
    hold.state === "UNKNOWN" &&
    hold.supplier_holds.every(
      (entry) => entry?.attempt_id === attempt.attempt_id || entry?.state === "RELEASED",
    );
  const release = releaseCustomer
    ? await releaseHoldInTx(tx, hold.request_id, "CUSTOMER")
    : undefined;
  if (release && !release.released) throw new HoldFundingError("Reconciliation release failed");
  const outcome = await resolveSupplierAttemptInTx(
    tx,
    evidence.verdict === "FINAL"
      ? { ...common, action: "SETTLE", supplier_cost_atoms: evidence.supplier_cost_atoms! }
      : { ...common, action: "RELEASE" },
  );
  if (!outcome.ok) {
    if (release) throw new HoldFundingError("Supplier resolution failed after customer release");
    return { result: outcome.code };
  }
  if (release) return { result: "released", release };
  return { result: evidence.verdict === "FINAL" ? "supplier_settled" : "supplier_released" };
}

function sameSupplierReceipt(row: ReceiptRow, input: ReconciliationReceipt) {
  return (
    row.request_id === input.request_id &&
    row.attempt_id === input.attempt_id &&
    row.account_id === input.account_id &&
    row.channel_id === input.channel_id &&
    row.currency === input.currency &&
    row.provider_request_id === input.provider_request_id &&
    row.evidence_ref === input.evidence_ref &&
    row.verdict === input.verdict &&
    row.supplier_cost_atoms === (input.verdict === "FINAL" ? input.supplier_cost_atoms : null)
  );
}

async function insertReceipt(tx: SQL, input: ReconciliationReceipt, identityConflict: boolean) {
  const customerUsage = input.verdict === "FINAL" ? input.customer_usage : undefined;
  const [created] = await tx`INSERT INTO public.billing_reconciliation_receipts
    (attempt_id, request_id, account_id, channel_id, currency, provider_request_id, evidence_ref, match_reason,
      actor, verdict, supplier_cost_atoms, customer_usage, customer_actor, identity_conflict, state, result)
    VALUES (${input.attempt_id}, ${input.request_id}, ${input.account_id}, ${input.channel_id}, ${input.currency},
      ${input.provider_request_id}, ${input.evidence_ref}, ${input.match_reason ?? null}, ${input.actor}, ${input.verdict},
      ${input.verdict === "FINAL" ? input.supplier_cost_atoms : null}::numeric, ${customerUsage ?? null}::jsonb,
      ${customerUsage === undefined ? null : input.actor}, ${identityConflict},
      ${identityConflict ? "REVIEW" : "PENDING"}, ${identityConflict ? "conflicting_receipt_identity" : null})
    ON CONFLICT DO NOTHING RETURNING attempt_id`;
  return created !== undefined;
}

type SupplierReceiptEvidence = SupplierReceiptScope &
  Pick<ReconciliationReceipt, "evidence_ref" | "actor"> &
  ({ verdict: "NOT_EXECUTED" } | { verdict: "FINAL"; supplier_cost_atoms: string });

export async function submitReceiptInTx(
  tx: SQL,
  receipt: ReconciliationReceipt,
  unresolvedOnly = false,
) {
  const input = {
    ...receipt,
    request_id: receipt.request_id.toLowerCase(),
    attempt_id: receipt.attempt_id.toLowerCase(),
    account_id: receipt.account_id.toLowerCase(),
    channel_id: receipt.channel_id.toLowerCase(),
  };
  const [hold] = await tx<Pick<UnknownHoldRow, "supplier_holds" | "state">[]>`
  SELECT supplier_holds::text, state FROM public.billing_holds
  WHERE request_id=${input.request_id} FOR NO KEY UPDATE`;
  const attempts = hold ? decodeSupplierHolds(hold.supplier_holds) : undefined;
  const attempt = findSupplierAttempt(attempts, input.attempt_id);
  if (!attempt || !identifiesAttempt(attempt, input))
    return { status: "identity_conflict" as const };
  if (
    unresolvedOnly &&
    attempt.state !== "UNKNOWN" &&
    !(hold?.state === "UNKNOWN" && attempt.state === "HELD")
  )
    return { status: "identity_conflict" as const };
  if (!attempt.provider_request_id && !input.match_reason)
    return { status: "match_evidence_required" as const };
  if (await insertReceipt(tx, input, false)) return { status: "accepted" as const };
  const existing = await tx<
    ReceiptRow[]
  >`SELECT *, supplier_cost_atoms::text FROM public.billing_reconciliation_receipts
  WHERE attempt_id=${input.attempt_id} OR (NOT identity_conflict AND account_id=${input.account_id}
    AND channel_id=${input.channel_id} AND currency=${input.currency}
    AND (provider_request_id=${input.provider_request_id} OR evidence_ref=${input.evidence_ref}))`;
  if (existing.some((row) => row.identity_conflict)) return { status: "receipt_conflict" as const };
  if (existing.length === 1 && sameSupplierReceipt(existing[0]!, input)) {
    const original = existing[0]!;
    const usage = input.verdict === "FINAL" ? input.customer_usage : undefined;
    if (usage === undefined || canonical(original.customer_usage) === canonical(usage))
      return { status: "replayed" as const, state: original.state };
    if (
      original.customer_usage === null &&
      (original.state === "PENDING" || original.state === "APPLIED") &&
      hold?.state === "UNKNOWN"
    ) {
      await tx`UPDATE public.billing_reconciliation_receipts SET customer_usage=${usage}::jsonb,
      customer_actor=${input.actor}, state='PENDING', result=NULL, reviewed_at=NULL WHERE attempt_id=${input.attempt_id}`;
      return { status: "accepted" as const };
    }
  }
  if (existing.length)
    await tx`UPDATE public.billing_reconciliation_receipts SET state='REVIEW',
  result='conflicting_receipt', reviewed_at=now()
  WHERE attempt_id=ANY(${existing.map((row) => row.attempt_id)}::uuid[]) AND (state='PENDING'
    OR (request_id=${input.request_id} AND ${hold?.state === "UNKNOWN" && !!attempt.usage_authorization?.conversation_v1}
      AND state='APPLIED' AND result='supplier_settled'))`;
  if (!existing.some((row) => row.attempt_id === input.attempt_id))
    await insertReceipt(tx, input, true);
  return { status: "receipt_conflict" as const };
}

export function createEvidenceReconciliation(
  db: SQL,
  notifyDetachedLocal: LeaseManager["notifyDetachedLocal"],
) {
  const { releaseExpiredCustomers, releaseUndispatched } = createReconciliationReleases(
    db,
    notifyDetachedLocal,
  );

  async function processReceipt() {
    const outcome = await withPgConcurrencyRetry(() =>
      db.begin(async (tx) => {
        const [holdRow] = await tx<UnknownHoldRow[]>`
        SELECT h.request_id,h.delivery_review,h.delivery_write, h.customer_deadline_at<=clock_timestamp() AS expired, h.state, h.supplier_holds::text, h.supplier_lease_id, h.wallet_lease_id, h.api_key_lease_id,
          h.held_atoms::text, h.enterprise_member_id
        FROM public.billing_reconciliation_receipts r JOIN public.billing_holds h USING (request_id)
        WHERE r.state='PENDING' AND h.state<>'HELD'
        ORDER BY r.created_at, r.attempt_id LIMIT 1 FOR NO KEY UPDATE OF h SKIP LOCKED
      `;
        if (!holdRow) return null;
        const hold: UnknownHold = {
          ...holdRow,
          supplier_holds: decodeSupplierHolds(holdRow.supplier_holds),
        };
        const [evidence] = await tx<ReceiptRow[]>`
        SELECT *, supplier_cost_atoms::text FROM public.billing_reconciliation_receipts
        WHERE request_id=${hold.request_id} AND state='PENDING'
        ORDER BY created_at, attempt_id LIMIT 1 FOR NO KEY UPDATE
      `;
        if (!evidence) return null;
        const appliedOutcome = await tx
          .savepoint((sp) => applyReceipt(sp, hold, evidence))
          .catch((error: unknown): ReceiptApplication => {
            if (error instanceof HoldFundingError) return { result: "accounting_constraint" };
            const sqlState = postgresState(error);
            if (!sqlState || !RECEIPT_CONSTRAINT_SQLSTATES.has(sqlState)) throw error;
            return { result: "accounting_constraint" };
          });
        const applied = ["settled", "released", "supplier_settled", "supplier_released"].includes(
          appliedOutcome.result,
        );
        await tx`UPDATE public.billing_reconciliation_receipts
        SET state=${applied ? "APPLIED" : "REVIEW"}, result=${appliedOutcome.result}, reviewed_at=now()
        WHERE attempt_id=${evidence.attempt_id}`;
        return { requestId: hold.request_id, release: appliedOutcome.release };
      }),
    );
    if (!outcome) return false;
    if (outcome.release) {
      notifyHoldRelease(notifyDetachedLocal, outcome.requestId, outcome.release);
    }
    return true;
  }

  type WaiverCursor = { created_at: string; request_id: string };
  let waiverAfter: WaiverCursor | undefined;

  async function applyWaiver(
    after?: WaiverCursor,
  ): Promise<
    | { kind: "applied"; cursor: WaiverCursor }
    | { kind: "skip"; cursor: WaiverCursor }
    | { kind: "empty" }
  > {
    const outcome = await db.begin(async (tx) => {
      const [hold] = await tx`
        SELECT h.request_id, h.created_at::text AS created_at, h.billing_account_id,
          h.held_atoms::text, h.supplier_holds->0 AS attempt, p.id AS policy_id
        FROM public.billing_holds h
        CROSS JOIN LATERAL (
          SELECT
            CASE WHEN h.supplier_holds->0->>'channel_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN (h.supplier_holds->0->>'channel_id')::uuid END AS channel_id,
            CASE WHEN h.supplier_holds->0->>'attempt_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN (h.supplier_holds->0->>'attempt_id')::uuid END AS attempt_id,
            CASE WHEN jsonb_typeof(h.supplier_holds->0->'held_atoms')='string'
              AND h.supplier_holds->0->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
              THEN (h.supplier_holds->0->>'held_atoms')::numeric END AS held_atoms
        ) parsed
        JOIN LATERAL (
          SELECT p.id, p.enabled, p.include_historical, p.eligible_since, p.age_seconds,
            p.billing_account_id,p.max_customer_atoms, p.limit_atoms, p.used_atoms, p.supplier_currency
          FROM public.billing_reconciliation_policies p
          WHERE parsed.channel_id IS NOT NULL
            AND p.channel_id=parsed.channel_id
            AND p.supplier_currency=h.supplier_holds->0->>'currency'
            AND (p.billing_account_id=h.billing_account_id OR p.billing_account_id IS NULL)
          ORDER BY (p.billing_account_id IS NULL) ASC
          LIMIT 1
        ) p ON true
        JOIN public.billing_reconciliation_budgets b ON b.currency=p.supplier_currency
        WHERE h.state='UNKNOWN' AND h.delivery_review IS NULL AND h.wallet_lease_id IS NULL AND h.supplier_lease_id IS NULL AND h.api_key_lease_id IS NULL
          ${after ? tx`AND (h.created_at, h.request_id) > (${after.created_at}::timestamptz, ${after.request_id}::uuid)` : tx``}
          AND jsonb_array_length(h.supplier_holds)=1 AND h.supplier_holds->0->>'state' IN ('HELD','UNKNOWN')
          AND h.delivery_confirmation_due_at IS NULL
          AND parsed.attempt_id IS NOT NULL
          AND parsed.held_atoms IS NOT NULL
          AND (h.customer_deadline_at IS NULL OR (
            h.customer_deadline_at>clock_timestamp() AND h.delivery_write->>'write_result'='completed'
            AND h.reconciliation_reason IN ('usage_missing','usage_incomplete')
            AND h.supplier_holds->0->'usage_authorization'->'conversation_v1'->>'waiver_without_lookup'='true'
            AND p.billing_account_id=h.billing_account_id AND NOT p.include_historical AND p.age_seconds IN (300,900)
            AND (h.delivery_write->>'original_held_atoms')::numeric <= p.max_customer_atoms))
          AND p.enabled AND (p.include_historical OR h.created_at>=p.eligible_since)
          AND COALESCE(h.reconciliation_started_at, h.expires_at) <= now() - p.age_seconds * interval '1 second'
          AND h.held_atoms > 0 AND h.held_atoms <= p.max_customer_atoms
          AND parsed.held_atoms <= LEAST(p.limit_atoms-p.used_atoms, b.limit_atoms-b.used_atoms)
          AND NOT EXISTS (SELECT 1 FROM public.billing_reconciliation_receipts r WHERE r.request_id=h.request_id)
        ORDER BY h.created_at, h.request_id LIMIT 1 FOR NO KEY UPDATE OF h SKIP LOCKED
      `;
      if (!hold) return { kind: "empty" as const };
      const cursor: WaiverCursor = {
        created_at: String(hold.created_at),
        request_id: String(hold.request_id),
      };
      const attempt = hold.attempt as SupplierHoldEntry;
      const [known] =
        await tx`SELECT 1 FROM public.billing_reconciliation_receipts WHERE request_id=${hold.request_id} LIMIT 1`;
      if (known) return { kind: "skip" as const, cursor };
      return tx
        .savepoint(async (sp) => {
          const [budget] = await sp`SELECT (limit_atoms-used_atoms)::text AS available
            FROM public.billing_reconciliation_budgets WHERE currency=${attempt.currency} FOR NO KEY UPDATE`;
          if (!budget || BigInt(budget.available) < BigInt(attempt.held_atoms))
            return { kind: "skip" as const, cursor };
          const [policy] = await sp`UPDATE public.billing_reconciliation_policies p
            SET used_atoms=used_atoms+${attempt.held_atoms}::numeric
            FROM public.billing_holds h WHERE h.request_id=${hold.request_id}
              AND p.id=${hold.policy_id}::uuid
              AND p.channel_id=${attempt.channel_id} AND p.supplier_currency=${attempt.currency}
              AND (p.billing_account_id=h.billing_account_id OR (
                p.billing_account_id IS NULL AND NOT EXISTS (
                  SELECT 1 FROM public.billing_reconciliation_policies exact
                  WHERE exact.billing_account_id=h.billing_account_id
                    AND exact.channel_id=p.channel_id
                    AND exact.supplier_currency=p.supplier_currency
                )
              ))
              AND (h.customer_deadline_at IS NULL OR (
            h.customer_deadline_at>clock_timestamp() AND h.delivery_write->>'write_result'='completed'
            AND h.reconciliation_reason IN ('usage_missing','usage_incomplete')
            AND h.supplier_holds->0->'usage_authorization'->'conversation_v1'->>'waiver_without_lookup'='true'
            AND p.billing_account_id=h.billing_account_id AND NOT p.include_historical AND p.age_seconds IN (300,900)
            AND (h.delivery_write->>'original_held_atoms')::numeric <= p.max_customer_atoms))
          AND p.enabled AND (p.include_historical OR h.created_at>=p.eligible_since)
              AND COALESCE(h.reconciliation_started_at, h.expires_at) <= now() - p.age_seconds * interval '1 second'
              AND h.held_atoms <= p.max_customer_atoms AND p.limit_atoms-p.used_atoms >= ${attempt.held_atoms}::numeric
            RETURNING p.id`;
          if (!policy) return { kind: "skip" as const, cursor };
          await sp`UPDATE public.billing_reconciliation_budgets SET used_atoms=used_atoms+${attempt.held_atoms}::numeric
            WHERE currency=${attempt.currency}`;
          const release = await releaseHoldInTx(sp, hold.request_id, "CUSTOMER");
          if (!release.released) throw Error("Reconciliation waiver release failed");
          await sp`INSERT INTO public.billing_reconciliation_waivers
            (request_id, attempt_id, policy_id, billing_account_id, channel_id, supplier_currency, supplier_risk_atoms, customer_released_atoms)
            VALUES (${hold.request_id}, ${attempt.attempt_id}, ${hold.policy_id}, ${hold.billing_account_id}, ${attempt.channel_id}, ${attempt.currency},
              ${attempt.held_atoms}::numeric, ${hold.held_atoms}::numeric)`;
          return { kind: "applied" as const, cursor, release };
        })
        .catch((error: unknown) => {
          const sqlState = postgresState(error);
          if (
            error instanceof HoldFundingError ||
            (sqlState !== undefined && RECEIPT_CONSTRAINT_SQLSTATES.has(sqlState))
          ) {
            return { kind: "skip" as const, cursor };
          }
          throw error;
        });
    });
    if (outcome.kind === "empty") return outcome;
    if (outcome.kind === "skip") return outcome;
    notifyHoldRelease(notifyDetachedLocal, outcome.cursor.request_id, outcome.release);
    return { kind: "applied", cursor: outcome.cursor };
  }

  return {
    ...createReconciliationDiscovery(db),

    submitReconciliationReceipt(receipt: ReconciliationReceipt) {
      return withPgConcurrencyRetry(() => db.begin((tx) => submitReceiptInTx(tx, receipt)));
    },

    submitDiscoveredSupplierReceipt(
      receipt: SupplierReceiptEvidence,
      expected?: SupplierReceiptTarget,
      transaction?: SQL,
    ) {
      async function submit(tx: SQL) {
        const match = await discoverSupplierReceiptTarget(tx, receipt, expected);
        if (match.status !== "matched") return match;
        return submitReceiptInTx(tx, { ...receipt, ...match.target });
      }
      if (transaction) return submit(transaction);
      return withPgConcurrencyRetry(() =>
        db.begin(async (tx) => {
          await tx`SET LOCAL statement_timeout = 1500`;
          return submit(tx);
        }),
      );
    },

    async processReconciliation(limit: number) {
      await recoverUnconfirmedDeliveries(db, limit);
      await releaseExpiredCustomers(limit);
      await releaseUndispatched(limit);
      await db`WITH overdue AS (
        SELECT h.request_id FROM public.inference_request_logs l
        JOIN public.billing_holds h ON h.request_id=l.request_id
        WHERE (l.status IS NULL OR l.status>=400) AND (l.diagnostics->>'business_output') IS DISTINCT FROM 'true'
          AND NOT EXISTS (SELECT 1 FROM public.billing_charges b WHERE b.request_id=h.request_id AND b.outcome='MODERATION_BLOCKED')
          AND l.started_at<=now()-interval '15 minutes'
          AND h.state='SETTLED' AND h.delivery_review IS NULL AND h.delivery_write IS NULL AND h.operation<>'videos'
          AND h.closed_at<=now()-interval '15 minutes'
        ORDER BY l.started_at,l.request_id LIMIT ${limit} FOR NO KEY UPDATE OF h SKIP LOCKED
      ) UPDATE public.billing_holds h SET delivery_review='{"reason":"UNCONFIRMED"}'::jsonb
          FROM overdue o WHERE h.request_id=o.request_id`;
      await db`WITH overdue_holdless AS (
        SELECT c.request_id
        FROM public.inference_request_logs l
        JOIN public.billing_charges c ON c.request_id = l.request_id
        LEFT JOIN public.billing_holds h ON h.request_id = c.request_id
        WHERE h.request_id IS NULL
          AND (l.status IS NULL OR l.status >= 400)
          AND (l.diagnostics->>'business_output') IS DISTINCT FROM 'true'
          AND c.outcome <> 'MODERATION_BLOCKED'
          AND c.operation <> 'videos'
          AND l.started_at <= now() - interval '15 minutes'
          AND c.created_at <= now() - interval '15 minutes'
        ORDER BY l.started_at, c.request_id
        LIMIT ${limit}
      )
      SELECT public.open_settled_delivery_review(o.request_id, '{"reason":"UNCONFIRMED"}'::jsonb)
      FROM overdue_holdless o`;
      let receipts = 0;
      let waivers = 0;
      while (receipts < limit && (await processReceipt())) receipts++;
      const waiverScanCap = Math.max(limit * 4, 64);
      let scanned = 0;
      let after = waiverAfter;
      let wrapped = false;
      while (waivers < limit && scanned < waiverScanCap) {
        const step = await applyWaiver(after);
        if (step.kind === "empty") {
          if (!after || wrapped) {
            after = undefined;
            break;
          }
          after = undefined;
          wrapped = true;
          continue;
        }
        scanned++;
        after = step.cursor;
        if (step.kind === "applied") waivers++;
      }
      waiverAfter = after;
      return { receipts, waivers };
    },

    async reviewReconciliationReceipt(input: {
      attempt_id: string;
      action: "RESUME" | "DISMISS";
      review_evidence_ref: string;
      reason: string;
      actor: string;
      customer_usage?: Usage | null | undefined;
    }) {
      return db.begin(async (tx) => {
        const [hold] = await tx`SELECT h.request_id FROM public.billing_reconciliation_receipts r
          JOIN public.billing_holds h USING (request_id) WHERE r.attempt_id=${input.attempt_id}
          FOR NO KEY UPDATE OF h`;
        if (!hold) return null;
        const [result] = await tx`UPDATE public.billing_reconciliation_receipts
          SET state=${input.action === "RESUME" ? "PENDING" : "DISMISSED"},
            review_history=review_history || jsonb_build_array(jsonb_build_object(
              'actor', ${input.actor}::text, 'action', ${input.action}::text,
              'reference', ${input.review_evidence_ref}::text, 'reason', ${input.reason}::text,
              'previous_result', result, 'previous_customer_usage', customer_usage,
              'previous_customer_actor', customer_actor, 'at', now())),
            customer_usage=CASE WHEN ${input.customer_usage !== undefined} THEN ${input.customer_usage ?? null}::jsonb ELSE customer_usage END,
            customer_actor=CASE WHEN ${input.customer_usage === null} THEN NULL WHEN ${input.customer_usage !== undefined} THEN ${input.actor} ELSE customer_actor END,
            reviewed_at=now(), result=NULL
          WHERE attempt_id=${input.attempt_id} AND state='REVIEW'
            AND (NOT identity_conflict OR ${input.action}='DISMISS')
            AND (${input.customer_usage === undefined || input.customer_usage === null} OR verdict='FINAL')
          RETURNING attempt_id, state`;
        return result ?? null;
      });
    },

    async putReconciliationBudget(currency: string, limitAtoms: string) {
      const [result] =
        await db`INSERT INTO public.billing_reconciliation_budgets (currency, limit_atoms)
        VALUES (${currency}, ${limitAtoms}::numeric)
        ON CONFLICT (currency) DO UPDATE SET limit_atoms=EXCLUDED.limit_atoms
        WHERE public.billing_reconciliation_budgets.used_atoms<=EXCLUDED.limit_atoms
        RETURNING currency, limit_atoms::text, used_atoms::text`;
      return result ?? null;
    },

    async putReconciliationPolicy(input: ReconciliationPolicy) {
      const billingAccountId = input.billing_account_id ?? null;
      const [result] = billingAccountId
        ? await db`INSERT INTO public.billing_reconciliation_policies
            (billing_account_id, channel_id, supplier_currency, enabled, include_historical, age_seconds, max_customer_atoms, limit_atoms)
            SELECT ${billingAccountId}::uuid, ${input.channel_id}::uuid, b.currency, ${input.enabled},
              ${input.include_historical}, ${input.age_seconds}, ${input.max_customer_atoms}::numeric, ${input.limit_atoms}::numeric
            FROM public.billing_reconciliation_budgets b WHERE b.currency=${input.supplier_currency}
            ON CONFLICT (billing_account_id, channel_id, supplier_currency) WHERE billing_account_id IS NOT NULL DO UPDATE SET
              eligible_since=CASE WHEN EXCLUDED.enabled AND NOT public.billing_reconciliation_policies.enabled
                THEN now() ELSE public.billing_reconciliation_policies.eligible_since END,
              enabled=EXCLUDED.enabled, include_historical=EXCLUDED.include_historical, age_seconds=EXCLUDED.age_seconds,
              max_customer_atoms=EXCLUDED.max_customer_atoms, limit_atoms=EXCLUDED.limit_atoms
            WHERE public.billing_reconciliation_policies.used_atoms<=EXCLUDED.limit_atoms
            RETURNING id, billing_account_id, channel_id, supplier_currency, enabled, include_historical,
              eligible_since, age_seconds, max_customer_atoms::text, limit_atoms::text, used_atoms::text`
        : await db`INSERT INTO public.billing_reconciliation_policies
            (billing_account_id, channel_id, supplier_currency, enabled, include_historical, age_seconds, max_customer_atoms, limit_atoms)
            SELECT NULL, ${input.channel_id}::uuid, b.currency, ${input.enabled},
              ${input.include_historical}, ${input.age_seconds}, ${input.max_customer_atoms}::numeric, ${input.limit_atoms}::numeric
            FROM public.billing_reconciliation_budgets b WHERE b.currency=${input.supplier_currency}
            ON CONFLICT (channel_id, supplier_currency) WHERE billing_account_id IS NULL DO UPDATE SET
              eligible_since=CASE WHEN EXCLUDED.enabled AND NOT public.billing_reconciliation_policies.enabled
                THEN now() ELSE public.billing_reconciliation_policies.eligible_since END,
              enabled=EXCLUDED.enabled, include_historical=EXCLUDED.include_historical, age_seconds=EXCLUDED.age_seconds,
              max_customer_atoms=EXCLUDED.max_customer_atoms, limit_atoms=EXCLUDED.limit_atoms
            WHERE public.billing_reconciliation_policies.used_atoms<=EXCLUDED.limit_atoms
            RETURNING id, billing_account_id, channel_id, supplier_currency, enabled, include_historical,
              eligible_since, age_seconds, max_customer_atoms::text, limit_atoms::text, used_atoms::text`;
      return result ?? null;
    },

    async listReconciliationBudgets() {
      return db<{ currency: string; limit_atoms: string; used_atoms: string }[]>`
        SELECT currency, limit_atoms::text, used_atoms::text
        FROM public.billing_reconciliation_budgets
        ORDER BY currency ASC
      `;
    },

    async listReconciliationPolicies() {
      return db<
        {
          id: string;
          billing_account_id: string | null;
          channel_id: string;
          supplier_currency: string;
          enabled: boolean;
          include_historical: boolean;
          eligible_since: string | null;
          age_seconds: number;
          max_customer_atoms: string;
          limit_atoms: string;
          used_atoms: string;
        }[]
      >`
        SELECT id::text, billing_account_id::text, channel_id::text, supplier_currency,
          enabled, include_historical,
          to_char(eligible_since AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS eligible_since,
          age_seconds, max_customer_atoms::text, limit_atoms::text, used_atoms::text
        FROM public.billing_reconciliation_policies
        ORDER BY enabled DESC, supplier_currency ASC, channel_id ASC, billing_account_id ASC NULLS FIRST
      `;
    },

    ...createReconciliationCases(db),
  };
}
