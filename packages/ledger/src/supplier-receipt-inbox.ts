import type { SQL } from "bun";
import type { createLedgerEngine } from "./engine.ts";
import { submitReceiptInTx } from "./reconciliation-evidence.ts";
import type { SupplierReceiptTarget } from "./reconciliation-discovery.ts";

type Receipt = {
  source: string;
  revision: number;
  evidence_ref: string;
  account_id: string;
  channel_id: string;
  currency: string;
  provider_request_id: string;
  supplier_cost_atoms: string | null;
};

type Ledger = Pick<ReturnType<typeof createLedgerEngine>, "submitDiscoveredSupplierReceipt">;
type PolledReceipt = Parameters<Ledger["submitDiscoveredSupplierReceipt"]>[0] & {
  source: string;
  revision: number;
};

type ReviewDecision = {
  evidence_ref: string;
  expected_revision: number;
  reason: string;
  actor: string;
} & (
  | { action: "RETRY" | "ARCHIVE" }
  | {
      action: "ASSOCIATE";
      request_id: string;
      attempt_id: string;
      evidence: "original" | "conflict";
    }
);

type ReceiptEvidence = Pick<Receipt, "currency" | "provider_request_id" | "supplier_cost_atoms">;

async function enqueueReceipt(tx: SQL, receipt: Receipt) {
  const [existing] = await tx<
    (Receipt & {
      status: string;
      association: (SupplierReceiptTarget & { conflicting_receipt?: ReceiptEvidence }) | null;
    })[]
  >`
    SELECT account_id, channel_id, currency, provider_request_id, supplier_cost_atoms::text, status,
      CASE WHEN status = 'MATCHED' AND review_history->-1->>'action' = 'ASSOCIATE'
        THEN review_history->-1 END AS association
    FROM public.supplier_receipt_inbox
    WHERE source = ${receipt.source} AND evidence_ref = ${receipt.evidence_ref}
  `;
  if (existing) {
    const sameScope =
      existing.account_id === receipt.account_id && existing.channel_id === receipt.channel_id;
    const agrees = (evidence: ReceiptEvidence) =>
      evidence.currency === receipt.currency &&
      evidence.provider_request_id === receipt.provider_request_id &&
      evidence.supplier_cost_atoms === receipt.supplier_cost_atoms;
    const sameEvidence = sameScope && agrees(existing);
    if (
      existing.status !== "REVIEW" &&
      (sameEvidence ||
        (sameScope &&
          existing.association?.conflicting_receipt &&
          agrees(existing.association.conflicting_receipt)))
    ) {
      return { status: "replayed" as const };
    }
    if (!sameEvidence && existing.status !== "ARCHIVED") {
      const conflict = {
        currency: receipt.currency,
        provider_request_id: receipt.provider_request_id,
        supplier_cost_atoms: receipt.supplier_cost_atoms,
      };
      await tx`UPDATE public.supplier_receipt_inbox
        SET status = 'REVIEW', review_reason = 'conflicting_delivery', review_revision = review_revision + 1,
            conflicting_receipt = ${conflict}::jsonb || jsonb_build_object('received_at', now())
        WHERE source = ${receipt.source} AND evidence_ref = ${receipt.evidence_ref}
          AND (status <> 'REVIEW' OR conflicting_receipt - 'received_at' IS DISTINCT FROM ${conflict}::jsonb)`;
      if (existing.status === "MATCHED") {
        await tx`UPDATE public.billing_reconciliation_receipts
          SET state = 'REVIEW', result = 'conflicting_delivery', reviewed_at = now()
          WHERE account_id = ${existing.account_id} AND channel_id = ${existing.channel_id}
            AND evidence_ref = ${receipt.evidence_ref} AND state = 'PENDING'
            AND CASE WHEN ${!!existing.association}
              THEN request_id = ${existing.association?.request_id ?? null}::uuid
                AND attempt_id = ${existing.association?.attempt_id ?? null}::uuid
              ELSE currency = ${existing.currency} AND provider_request_id = ${existing.provider_request_id}
                AND actor = ${"upstream-webhook:" + receipt.source}
            END`;
      }
    }
    return { status: "receipt_conflict" as const };
  }
  const [full] = await tx`SELECT 1 FROM public.supplier_receipt_inbox
    WHERE source = ${receipt.source} AND status = 'PENDING' OFFSET 999 LIMIT 1`;
  if (full) return { status: "inbox_full" as const };
  await tx`INSERT INTO public.supplier_receipt_inbox
    (source, revision, evidence_ref, account_id, channel_id, currency, provider_request_id, supplier_cost_atoms)
    VALUES (${receipt.source}, ${receipt.revision}, ${receipt.evidence_ref}, ${receipt.account_id},
      ${receipt.channel_id}, ${receipt.currency}, ${receipt.provider_request_id}, ${receipt.supplier_cost_atoms})`;
  return { status: "accepted" as const };
}

export function createSupplierReceiptInbox(db: SQL, ledger: Ledger) {
  return {
    receivePolled(receipt: PolledReceipt, target: SupplierReceiptTarget) {
      return db.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(88421112, hashtext(${receipt.source}))`;
        const [connection] = await tx`SELECT 1 FROM public.supplier_accounting_current
          WHERE id = ${receipt.source} AND active AND revision = ${receipt.revision}
            AND account_id = ${receipt.account_id} AND channel_id = ${receipt.channel_id}
            AND settings->'poll'->>'currency' = ${receipt.currency} AND NOT (settings->'poll' ? 'page')`;
        if (!connection) return { status: "source_changed" as const };
        const result = await ledger.submitDiscoveredSupplierReceipt(receipt, target, tx);
        if (result.status === "matched_terminal" || result.status === "settled_amount_mismatch") {
          const matched = result.status === "matched_terminal";
          const audit = {
            action: "VERIFY_TERMINAL",
            reason: result.status,
            evidence_ref: receipt.evidence_ref,
            actor: receipt.actor,
            request_id: target.request_id,
            attempt_id: target.attempt_id,
            verdict: receipt.verdict,
            ...(receipt.verdict === "FINAL" && {
              supplier_cost_atoms: receipt.supplier_cost_atoms,
            }),
          };
          await tx`UPDATE public.supplier_receipt_inbox
            SET status=${matched ? "MATCHED" : "REVIEW"}, review_reason=${matched ? null : result.status},
              review_revision=review_revision+1,
              review_history=review_history || jsonb_build_array(${audit}::jsonb || jsonb_build_object('reviewed_at', now()))
            WHERE source=${receipt.source} AND status='PENDING' AND match_until>now()
              AND supplier_cost_atoms IS NULL AND account_id=${receipt.account_id}::uuid
              AND channel_id=${receipt.channel_id}::uuid AND currency=${receipt.currency}
              AND provider_request_id=${receipt.provider_request_id}`;
        }
        return result;
      });
    },

    receive(receipt: Receipt) {
      return db.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(88421112, hashtext(${receipt.source}))`;
        const [connection] = await tx`SELECT 1 FROM public.supplier_accounting_current
          WHERE id = ${receipt.source} AND active AND revision = ${receipt.revision}
            AND account_id = ${receipt.account_id} AND channel_id = ${receipt.channel_id}
            AND settings->'webhook'->>'currency' = ${receipt.currency}
            AND (settings->'webhook'->>'delivery' = 'notification') = ${receipt.supplier_cost_atoms === null}`;
        if (!connection) return { status: "source_changed" as const };
        return enqueueReceipt(tx, receipt);
      });
    },

    receiveBatch(input: {
      source: string;
      revision: number;
      account_id: string;
      currency: string;
      items: Pick<Receipt, "provider_request_id" | "evidence_ref" | "supplier_cost_atoms">[];
      page?: { previous: string | null; next: string | null };
    }) {
      return db.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(88421112, hashtext(${input.source}))`;
        const [connection] = await tx<{ channel_id: string }[]>`SELECT channel_id
          FROM public.supplier_accounting_current
          WHERE id = ${input.source} AND active AND revision = ${input.revision} AND account_id = ${input.account_id}
            AND CASE WHEN ${!!input.page}
              THEN settings->'poll'->>'currency' = ${input.currency} AND settings->'poll' ? 'page'
              ELSE ${input.currency} IN (settings->>'import_currency', settings->'poll'->>'currency', settings->'webhook'->>'currency')
            END`;
        if (!connection) return { status: "source_changed" as const };
        if (input.page) {
          const [current] = await tx<{ cursor: string | null }[]>`SELECT cursor
            FROM public.supplier_accounting_poll_status WHERE source = ${input.source} AND revision = ${input.revision}
            FOR UPDATE`;
          if (!current || current.cursor !== input.page.previous)
            return { status: "cursor_changed" as const };
        }
        const results = [];
        for (const item of input.items) {
          const result = await enqueueReceipt(tx, {
            ...input,
            ...item,
            channel_id: connection.channel_id,
          });
          results.push({ evidence_ref: item.evidence_ref, status: result.status });
          if (input.page && result.status === "inbox_full")
            return { status: "inbox_full" as const, results };
        }
        if (input.page) {
          await tx`UPDATE public.supplier_accounting_poll_status SET cursor = ${input.page.next}
            WHERE source = ${input.source} AND revision = ${input.revision}`;
        }
        return { status: "received" as const, results };
      });
    },

    decide(accountId: string, source: string, decision: ReviewDecision) {
      return db.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(88421112, hashtext(${source}))`;
        const [receipt] = await tx<
          (Receipt & { review_reason: string; conflicting_receipt: ReceiptEvidence | null })[]
        >`
          SELECT source, evidence_ref, account_id, channel_id, currency, provider_request_id,
            supplier_cost_atoms::text, review_reason, conflicting_receipt
          FROM public.supplier_receipt_inbox
          WHERE source = ${source} AND evidence_ref = ${decision.evidence_ref} AND account_id = ${accountId}
            AND status = 'REVIEW' AND review_revision = ${decision.expected_revision}
          FOR UPDATE`;
        if (!receipt) return { status: "review_changed" as const };

        if (
          decision.action === "RETRY" &&
          !["receipt_timeout", "identity_conflict"].includes(receipt.review_reason)
        ) {
          return { status: "manual_review_required" as const };
        }

        if (decision.action === "ASSOCIATE") {
          const selected = decision.evidence === "conflict" ? receipt.conflicting_receipt : receipt;
          if (!selected || selected.supplier_cost_atoms === null)
            return { status: "missing_amount" as const };
          const result = await submitReceiptInTx(
            tx,
            {
              account_id: receipt.account_id,
              channel_id: receipt.channel_id,
              currency: selected.currency,
              provider_request_id: selected.provider_request_id,
              supplier_cost_atoms: selected.supplier_cost_atoms,
              evidence_ref: receipt.evidence_ref,
              request_id: decision.request_id,
              attempt_id: decision.attempt_id,
              actor: decision.actor,
              match_reason: decision.reason,
              verdict: "FINAL",
            },
            true,
          );
          if (
            result.status === "replayed" &&
            result.state !== "PENDING" &&
            result.state !== "APPLIED"
          )
            return { status: "ledger_review_required" as const };
          if (result.status !== "accepted" && result.status !== "replayed") return result;
        }

        const status =
          decision.action === "RETRY"
            ? "PENDING"
            : decision.action === "ARCHIVE"
              ? "ARCHIVED"
              : "MATCHED";
        const entry = {
          action: decision.action,
          actor: decision.actor,
          reason: decision.reason,
          ...(receipt.conflicting_receipt && { conflicting_receipt: receipt.conflicting_receipt }),
          ...(decision.action === "ASSOCIATE" && {
            request_id: decision.request_id,
            attempt_id: decision.attempt_id,
            evidence: decision.evidence,
          }),
        };
        await tx`UPDATE public.supplier_receipt_inbox
          SET status = ${status}, review_reason = NULL, review_revision = review_revision + 1,
              next_at = now(), match_until = now() + interval '7 days',
              review_history = review_history || jsonb_build_array(${entry}::jsonb || jsonb_build_object('reviewed_at', now()))
          WHERE source = ${source} AND evidence_ref = ${decision.evidence_ref}`;
        return { status: "decided" as const, receipt_status: status };
      });
    },

    async apply(limit: number, signal: AbortSignal) {
      for (let index = 0; index < limit && !signal.aborted; index++) {
        const found = await db.begin(async (tx) => {
          const [receipt] = await tx<Pick<Receipt, "source" | "evidence_ref">[]>`
            WITH next AS (
              SELECT source, evidence_ref FROM public.supplier_receipt_inbox
              WHERE status = 'PENDING' AND next_at <= now() ORDER BY next_at LIMIT 1 FOR UPDATE SKIP LOCKED
            )
            UPDATE public.supplier_receipt_inbox inbox SET next_at = now() + interval '30 seconds'
            FROM next WHERE inbox.source = next.source AND inbox.evidence_ref = next.evidence_ref
            RETURNING inbox.source, inbox.evidence_ref
          `;
          return receipt;
        });
        if (!found) break;
        await db.begin(async (tx) => {
          await tx`SET LOCAL statement_timeout = 1500`;
          await tx`SELECT pg_advisory_xact_lock(88421112, hashtext(${found.source}))`;
          const [receipt] = await tx<(Receipt & { expired: boolean })[]>`
            SELECT source, evidence_ref, revision, account_id, channel_id,
              currency, provider_request_id, supplier_cost_atoms::text,
              match_until <= now() AS expired
            FROM public.supplier_receipt_inbox
            WHERE source = ${found.source} AND evidence_ref = ${found.evidence_ref} AND status = 'PENDING'
            FOR UPDATE
          `;
          if (!receipt) return;
          let reason: string | null = null;
          if (receipt.supplier_cost_atoms === null) {
            const [match] = await tx<
              { state: string }[]
            >`SELECT state FROM public.billing_reconciliation_receipts
              WHERE account_id = ${receipt.account_id} AND channel_id = ${receipt.channel_id}
                AND currency = ${receipt.currency} AND provider_request_id = ${receipt.provider_request_id}
                AND NOT identity_conflict`;
            if (!match && !receipt.expired) return;
            if (!match) reason = "receipt_timeout";
            else if (match.state === "REVIEW" || match.state === "DISMISSED")
              reason = "receipt_needs_review";
          } else {
            const result = await ledger.submitDiscoveredSupplierReceipt(
              {
                ...receipt,
                supplier_cost_atoms: receipt.supplier_cost_atoms,
                verdict: "FINAL",
                actor: `upstream-webhook:${receipt.source}`,
              },
              undefined,
              tx,
            );
            if (result.status === "awaiting_match" && !receipt.expired) return;
            if (result.status === "awaiting_match") reason = "receipt_timeout";
            else if (
              result.status === "replayed" &&
              (result.state === "REVIEW" || result.state === "DISMISSED")
            )
              reason = "receipt_needs_review";
            else if (
              result.status !== "accepted" &&
              result.status !== "replayed" &&
              result.status !== "matched_terminal"
            )
              reason = result.status;
          }
          await tx`UPDATE public.supplier_receipt_inbox SET status = ${reason ? "REVIEW" : "MATCHED"},
            review_reason = ${reason}, review_revision = review_revision + 1
            WHERE source = ${found.source} AND evidence_ref = ${found.evidence_ref}`;
        });
      }
    },
  };
}
