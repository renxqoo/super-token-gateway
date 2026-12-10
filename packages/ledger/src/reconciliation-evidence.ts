import type { SQL } from "bun";
import { canonical, hasCompleteSnapshotUsage, SERVICE_POINTS, type Pricing } from "@gateway/kernel";
import type { Usage } from "@gateway/ai/values";
import type {
  CommitTerminalInput,
  CommitTerminalResult,
  PriceBasis,
  ReconciliationCaseCounts,
  ReconciliationCaseQuery,
  ReconciliationPolicy,
  ReconciliationReceipt,
  SupplierHoldEntry,
} from "./types.ts";
import { notifyHoldRelease, releaseHoldInTx } from "./hold-transitions.ts";
import { HoldFundingError } from "./leases.ts";
import { applyDirectSettlements } from "./settlement-direct.ts";
import { findSupplierAttempt } from "./supplier-overrun.ts";
import {
  allSupplierAttemptsKnown,
  decodeSupplierHolds,
  type StoredSupplierHoldEntry,
} from "./supplier-reservations.ts";
import { priceSettlement } from "./settlement-pricing.ts";
import { resolveSupplierAttemptInTx, scalePricingRates } from "./reconciliation.ts";
import type { LeaseManager } from "./lease-manager.ts";
import { parseAtoms, postgresState, UUID_PATTERN, withPgConcurrencyRetry } from "./funds.ts";

const RECEIPT_CONSTRAINT_SQLSTATES = new Set(["22003", "23514", "23503", "22P02", "23505"]);

function hasValidPriceAdjustment(
  adjustment: unknown,
): adjustment is NonNullable<StoredSupplierHoldEntry["customer_price_adjustment"]> {
  if (typeof adjustment !== "object" || adjustment === null || Array.isArray(adjustment))
    return false;
  const { override_id, discount_numerator, discount_denominator } = adjustment as Record<
    string,
    unknown
  >;
  if (override_id !== null && (typeof override_id !== "string" || !UUID_PATTERN.test(override_id)))
    return false;
  if (
    discount_numerator !== null &&
    (typeof discount_numerator !== "string" || (parseAtoms(discount_numerator) ?? 0n) <= 0n)
  )
    return false;
  if (
    discount_denominator !== null &&
    (typeof discount_denominator !== "string" || (parseAtoms(discount_denominator) ?? 0n) <= 0n)
  )
    return false;
  return true;
}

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
  request_id: string;
  state: string;
  supplier_holds: StoredSupplierHoldEntry[];
  supplier_lease_id: string | null;
  wallet_lease_id: string | null;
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
  tx: SQL,
  hold: UnknownHold,
  attempt: StoredSupplierHoldEntry,
  evidence: ReceiptRow,
): Promise<string> {
  if (
    hold.state !== "UNKNOWN" ||
    hold.supplier_lease_id ||
    hold.wallet_lease_id ||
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
    (price) => price.id === attempt.customer_price_version_id && price.side === "CUSTOMER",
  );
  const supplier = prices.find(
    (price) =>
      price.id === attempt.cost_version_id &&
      price.side === "SUPPLIER" &&
      (price.currency === attempt.currency ||
        (attempt.supplier_pricing_snapshot !== undefined &&
          attempt.supplier_pricing_snapshot !== null &&
          typeof attempt.supplier_pricing_snapshot === "object" &&
          price.currency === attempt.supplier_pricing_snapshot.base_currency)),
  );
  if (!customer || !supplier) return "historical_price_unavailable";
  const usage = evidence.customer_usage;
  const adjustment = attempt.customer_price_adjustment;
  const customerSnapshot = attempt.customer_pricing_snapshot;
  const supplierSnapshot = attempt.supplier_pricing_snapshot;
  const effectiveBasis = customerSnapshot ? customerSnapshot.basis : customer.basis;
  if (
    (customerSnapshot
      ? !hasCompleteSnapshotUsage(customerSnapshot, usage)
      : customer.basis === "PROVIDER_USAGE" &&
        Object.keys(customer.rates).some((metric) => usage[metric as keyof Usage] === undefined)) ||
    (effectiveBasis === "INPUT_CHARACTERS" && usage.characters === undefined)
  )
    return "incomplete_customer_usage";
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
    billing_pricing: {
      currency: customerSnapshot ? customerSnapshot.currency : customer.currency,
      rates: scalePricingRates(
        customer.rates,
        adjustment.discount_numerator,
        adjustment.discount_denominator,
      ),
    },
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
      !hold.enterprise_member_id &&
      item.billing_pricing.currency !== SERVICE_POINTS &&
      customerAtoms > BigInt(hold.held_atoms)
    )
      return "customer_authorization_exceeded";
  } catch {
    return "invalid_customer_usage";
  }
  const results: CommitTerminalResult[] = [];
  await applyDirectSettlements(tx, [{ index: 0, item, source: "receipt" }], results, true);
  if (!results[0]?.ok) return "settlement_rejected";
  return "settled";
}

type ReceiptApplication = {
  result: string;
  release?: Awaited<ReturnType<typeof releaseHoldInTx>>;
};

async function applyReceipt(
  tx: SQL,
  hold: UnknownHold,
  evidence: ReceiptRow,
): Promise<ReceiptApplication> {
  const attempt = findSupplierAttempt(hold.supplier_holds, evidence.attempt_id);
  if (!attempt || !identifiesAttempt(attempt, evidence)) return { result: "identity_conflict" };
  if (!allSupplierAttemptsKnown(hold.supplier_holds))
    return { result: "supplier_attempt_conflict" };
  if (
    evidence.verdict === "FINAL" &&
    evidence.customer_usage &&
    hold.state === "UNKNOWN" &&
    hold.supplier_holds.at(-1) === attempt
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
  const outcome = await resolveSupplierAttemptInTx(
    tx,
    evidence.verdict === "FINAL"
      ? { ...common, action: "SETTLE", supplier_cost_atoms: evidence.supplier_cost_atoms! }
      : { ...common, action: "RELEASE" },
  );
  if (!outcome.ok) return { result: outcome.code };
  if (
    evidence.verdict === "NOT_EXECUTED" &&
    hold.state === "UNKNOWN" &&
    hold.supplier_holds.every(
      (entry) => entry?.attempt_id === attempt.attempt_id || entry?.state === "RELEASED",
    )
  ) {
    const release = await releaseHoldInTx(tx, hold.request_id);
    if (!release.released) throw Error("Reconciliation release failed");
    return { result: "released", release };
  }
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

export function createEvidenceReconciliation(
  db: SQL,
  notifyDetachedLocal: LeaseManager["notifyDetachedLocal"],
) {
  async function processReceipt() {
    const outcome = await withPgConcurrencyRetry(() =>
      db.begin(async (tx) => {
        const [holdRow] = await tx<UnknownHoldRow[]>`
        SELECT h.request_id, h.state, h.supplier_holds::text, h.supplier_lease_id, h.wallet_lease_id,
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
            p.max_customer_atoms, p.limit_atoms, p.used_atoms, p.supplier_currency
          FROM public.billing_reconciliation_policies p
          WHERE parsed.channel_id IS NOT NULL
            AND p.channel_id=parsed.channel_id
            AND p.supplier_currency=h.supplier_holds->0->>'currency'
            AND (p.billing_account_id=h.billing_account_id OR p.billing_account_id IS NULL)
          ORDER BY (p.billing_account_id IS NULL) ASC
          LIMIT 1
        ) p ON true
        JOIN public.billing_reconciliation_budgets b ON b.currency=p.supplier_currency
        WHERE h.state='UNKNOWN' AND h.wallet_lease_id IS NULL AND h.supplier_lease_id IS NULL
          ${after ? tx`AND (h.created_at, h.request_id) > (${after.created_at}::timestamptz, ${after.request_id}::uuid)` : tx``}
          AND jsonb_array_length(h.supplier_holds)=1 AND h.supplier_holds->0->>'state' IN ('HELD','UNKNOWN')
          AND parsed.attempt_id IS NOT NULL
          AND parsed.held_atoms IS NOT NULL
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
    async claimReconciliationPoll(
      scope: { account_id: string; channel_id: string; currency: string },
      intervalMs: number,
      maxIntervalMs = intervalMs,
    ) {
      return db.begin(async (tx) => {
        const [candidate] = await tx<
          {
            request_id: string;
            attempt_id: string;
            provider_request_id: string;
          }[]
        >`
          SELECT h.request_id, parsed.attempt_id, a->>'provider_request_id' AS provider_request_id
          FROM public.billing_holds h
          CROSS JOIN LATERAL jsonb_array_elements(h.supplier_holds) a
          CROSS JOIN LATERAL (
            SELECT CASE WHEN a->>'attempt_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN (a->>'attempt_id')::uuid END AS attempt_id
          ) parsed
          LEFT JOIN public.billing_reconciliation_polls p ON p.attempt_id=parsed.attempt_id
          WHERE (h.state='UNKNOWN' OR h.state IN ('SETTLED','RELEASED')
            AND h.supplier_holds @> '[{"state":"UNKNOWN"}]' AND a->>'state'='UNKNOWN')
            AND parsed.attempt_id IS NOT NULL
            AND a->>'state' IN ('HELD','UNKNOWN') AND h.supplier_lease_id IS NULL
            AND lower(a->>'account_id')=${scope.account_id.toLowerCase()}
            AND lower(a->>'channel_id')=${scope.channel_id.toLowerCase()}
            AND a->>'currency'=${scope.currency} AND a->>'provider_request_id' IS NOT NULL
            AND (p.next_at IS NULL OR p.next_at<=now())
            AND NOT EXISTS (SELECT 1 FROM public.billing_reconciliation_receipts r
              WHERE r.attempt_id=parsed.attempt_id)
          ORDER BY p.next_at NULLS FIRST, h.created_at, h.request_id
          LIMIT 1 FOR NO KEY UPDATE OF h SKIP LOCKED
        `;
        if (!candidate) return null;
        const [scheduled] =
          await tx`INSERT INTO public.billing_reconciliation_polls (attempt_id, request_id, next_at)
          VALUES (${candidate.attempt_id}, ${candidate.request_id}, now()+${intervalMs} * interval '1 millisecond')
          ON CONFLICT (attempt_id) DO UPDATE SET
            next_at=now() + LEAST(${maxIntervalMs}::bigint,
              ${intervalMs}::bigint * (1::bigint << LEAST(public.billing_reconciliation_polls.poll_count, 30))) * interval '1 millisecond',
            poll_count=LEAST(public.billing_reconciliation_polls.poll_count + 1, 31)
          WHERE public.billing_reconciliation_polls.next_at<=now() RETURNING attempt_id`;
        return scheduled ? candidate : null;
      });
    },

    async submitReconciliationReceipt(receipt: ReconciliationReceipt) {
      const input = {
        ...receipt,
        request_id: receipt.request_id.toLowerCase(),
        attempt_id: receipt.attempt_id.toLowerCase(),
        account_id: receipt.account_id.toLowerCase(),
        channel_id: receipt.channel_id.toLowerCase(),
      };
      return withPgConcurrencyRetry(() =>
        db.begin(async (tx) => {
          const [hold] = await tx<Pick<UnknownHoldRow, "supplier_holds" | "state">[]>`
          SELECT supplier_holds::text, state FROM public.billing_holds
          WHERE request_id=${input.request_id} FOR NO KEY UPDATE`;
          const attempts = hold ? decodeSupplierHolds(hold.supplier_holds) : undefined;
          const attempt = findSupplierAttempt(attempts, input.attempt_id);
          if (!attempt || !identifiesAttempt(attempt, input))
            return { status: "identity_conflict" as const };
          if (!attempt.provider_request_id && !input.match_reason)
            return { status: "match_evidence_required" as const };
          if (await insertReceipt(tx, input, false)) return { status: "accepted" as const };
          const existing = await tx<
            ReceiptRow[]
          >`SELECT *, supplier_cost_atoms::text FROM public.billing_reconciliation_receipts
          WHERE attempt_id=${input.attempt_id} OR (NOT identity_conflict AND account_id=${input.account_id}
            AND (provider_request_id=${input.provider_request_id} OR evidence_ref=${input.evidence_ref}))`;
          if (existing.some((row) => row.identity_conflict))
            return { status: "receipt_conflict" as const };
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
          WHERE attempt_id=ANY(${existing.map((row) => row.attempt_id)}::uuid[]) AND state='PENDING'`;
          if (!existing.some((row) => row.attempt_id === input.attempt_id))
            await insertReceipt(tx, input, true);
          return { status: "receipt_conflict" as const };
        }),
      );
    },

    async processReconciliation(limit: number) {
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

    async queryReconciliationCases(input: ReconciliationCaseQuery = {}) {
      const limit = Math.min(500, Math.max(1, input.limit ?? 100));
      const offset = Math.max(0, input.offset ?? 0);
      const days = Math.min(36500, Math.max(0, input.min_age_days ?? 0));
      const filter = input.filter ?? "all";
      const billingAccountId = input.billing_account_id ?? null;
      const accountId = input.account_id ? input.account_id.toLowerCase() : null;
      const channelId = input.channel_id ? input.channel_id.toLowerCase() : null;
      const requestId = input.request_id ?? null;

      const isUnknown = db`(h.state = 'UNKNOWN' OR (h.state IN ('SETTLED','RELEASED') AND h.supplier_holds @> '[{"state":"UNKNOWN"}]'))`;
      const isOverrun = db`h.supplier_holds @> '[{"overrun":{"state":"PENDING"}}]'::jsonb`;
      const isReview = db`EXISTS (SELECT 1 FROM public.billing_reconciliation_receipts r WHERE r.request_id = h.request_id AND r.state = 'REVIEW')`;
      const candidatesCte = db`
        WITH candidates AS (
          SELECT request_id FROM public.billing_holds WHERE state = 'UNKNOWN'
          UNION
          SELECT request_id FROM public.billing_holds
          WHERE state IN ('SETTLED', 'RELEASED') AND supplier_holds @> '[{"state":"UNKNOWN"}]'
          UNION
          SELECT request_id FROM public.billing_holds
          WHERE supplier_holds @> '[{"overrun":{"state":"PENDING"}}]'::jsonb
          UNION
          SELECT request_id FROM public.billing_reconciliation_receipts WHERE state = 'REVIEW'
        )
      `;
      const baseScope = db`
        WHERE (h.created_at <= now() - ${days} * interval '1 day')
          AND (${billingAccountId}::uuid IS NULL OR h.billing_account_id = ${billingAccountId}::uuid)
          AND (${requestId}::uuid IS NULL OR h.request_id = ${requestId}::uuid)
          AND (${accountId}::text IS NULL OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(h.supplier_holds) a
            WHERE lower(a->>'account_id') = ${accountId}
          ))
          AND (${channelId}::text IS NULL OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(h.supplier_holds) a
            WHERE lower(a->>'channel_id') = ${channelId}
          ))
      `;
      const filterClause =
        filter === "overrun"
          ? db`AND ${isOverrun}`
          : filter === "unknown"
            ? db`AND ${isUnknown}`
            : filter === "review"
              ? db`AND ${isReview}`
              : filter === "released"
                ? db`AND h.state = 'RELEASED'`
                : db``;

      const [data, [summary]] = await Promise.all([
        db<
          {
            request_id: string;
            billing_account_id: string;
            model: string;
            operation: string;
            state: string;
            created_at: Date;
            reconciliation_started_at: Date | null;
            reconciliation_reason: string | null;
            held_atoms: string;
            supplier_holds: SupplierHoldEntry[];
            waived_at: Date | null;
            receipts: {
              attempt_id: string;
              state: string;
              result: string | null;
              evidence_ref: string;
            }[];
          }[]
        >`${candidatesCte}
          SELECT h.request_id, h.billing_account_id, h.model, h.operation, h.state, h.created_at,
            h.reconciliation_started_at, h.reconciliation_reason,
            h.held_atoms::text, h.supplier_holds, w.created_at AS waived_at,
            COALESCE((SELECT jsonb_agg(jsonb_build_object('attempt_id', r.attempt_id, 'state', r.state,
              'result', r.result, 'evidence_ref', r.evidence_ref)) FROM public.billing_reconciliation_receipts r WHERE r.request_id=h.request_id), '[]') AS receipts
          FROM candidates c
          JOIN public.billing_holds h USING (request_id)
          LEFT JOIN public.billing_reconciliation_waivers w USING (request_id)
          ${baseScope}
          ${filterClause}
          ORDER BY h.created_at, h.request_id
          LIMIT ${limit} OFFSET ${offset}`,
        db<
          {
            total: number;
            filtered_total: number;
            unknown: number;
            overrun: number;
            review: number;
            released: number;
          }[]
        >`${candidatesCte}
          SELECT
            count(*)::int AS total,
            count(*) FILTER (WHERE true ${filterClause})::int AS filtered_total,
            count(*) FILTER (WHERE ${isUnknown})::int AS unknown,
            count(*) FILTER (WHERE ${isOverrun})::int AS overrun,
            count(*) FILTER (WHERE ${isReview})::int AS review,
            count(*) FILTER (WHERE h.state = 'RELEASED')::int AS released
          FROM candidates c
          JOIN public.billing_holds h USING (request_id)
          ${baseScope}`,
      ]);

      const counts: ReconciliationCaseCounts = {
        total: Number(summary?.total ?? 0),
        unknown: Number(summary?.unknown ?? 0),
        overrun: Number(summary?.overrun ?? 0),
        review: Number(summary?.review ?? 0),
        released: Number(summary?.released ?? 0),
      };
      return {
        data,
        total: Number(summary?.filtered_total ?? 0),
        limit,
        offset,
        counts,
      };
    },

    async listReconciliationCases(limit: number, days: number) {
      const res = await this.queryReconciliationCases({ limit, min_age_days: days });
      return res.data;
    },
  };
}
