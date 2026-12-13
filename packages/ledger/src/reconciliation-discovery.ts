import type { SQL } from "bun";

export type SupplierReceiptScope = {
  account_id: string;
  channel_id: string;
  currency: string;
  provider_request_id: string;
};

export type SupplierReceiptTarget = { request_id: string; attempt_id: string };

function findClosedSupplierReceiptTargetsInTx(tx: SQL, scope: SupplierReceiptScope) {
  const identity = {
    account_id: scope.account_id.toLowerCase(),
    channel_id: scope.channel_id.toLowerCase(),
    currency: scope.currency,
    provider_request_id: scope.provider_request_id,
  };
  return tx<(SupplierReceiptTarget & { state: string; recorded_atoms: string | null })[]>`
    SELECT h.request_id::text, a->>'attempt_id' AS attempt_id, a->>'state' AS state,
      coalesce(a->'resolution'->>'supplier_cost_atoms', charge.supplier_cost_atoms::text) AS recorded_atoms
    FROM public.billing_holds h
    CROSS JOIN LATERAL jsonb_array_elements(h.supplier_holds) a
    LEFT JOIN public.billing_charges charge ON charge.request_id = h.request_id
      AND charge.selected_attempt_id::text = a->>'attempt_id' AND charge.supplier_currency = ${scope.currency}
    WHERE h.supplier_holds @? '$[*].provider_request_id'
      AND h.supplier_holds @> ${[identity]}::jsonb AND a @> ${identity}::jsonb
      AND a->>'state' IN ('SETTLED', 'RELEASED')
    LIMIT 2
  `;
}

function findSupplierReceiptTargetsInTx(tx: SQL, scope: SupplierReceiptScope) {
  const account = scope.account_id.toLowerCase();
  const channel = scope.channel_id.toLowerCase();
  return tx<SupplierReceiptTarget[]>`
    WITH pending AS (
      SELECT DISTINCT h.request_id::text, lower(a->>'attempt_id') AS attempt_id
      FROM public.billing_holds h
      CROSS JOIN LATERAL jsonb_array_elements(h.supplier_holds) a
      WHERE (h.state='UNKNOWN' OR
        (h.state IN ('SETTLED','RELEASED') AND h.supplier_holds @> '[{"state":"UNKNOWN"}]'))
        AND h.supplier_holds @> ${[{ provider_request_id: scope.provider_request_id }]}::jsonb
        AND h.supplier_lease_id IS NULL
        AND (a->>'state'='UNKNOWN' OR (h.state='UNKNOWN' AND a->>'state'='HELD'))
        AND a->>'provider_request_id'=${scope.provider_request_id}
        AND lower(a->>'account_id')=${account}
        AND lower(a->>'channel_id')=${channel}
        AND a->>'currency'=${scope.currency}
        AND a->>'attempt_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      LIMIT 2
    )
    SELECT request_id, attempt_id FROM pending
    UNION
    SELECT request_id::text, attempt_id::text FROM public.billing_reconciliation_receipts
    WHERE account_id=${account}::uuid AND channel_id=${channel}::uuid
      AND currency=${scope.currency} AND provider_request_id=${scope.provider_request_id}
      AND NOT identity_conflict
    LIMIT 2
  `;
}

export async function discoverSupplierReceiptTarget(
  tx: SQL,
  receipt: SupplierReceiptScope &
    ({ verdict: "NOT_EXECUTED" } | { verdict: "FINAL"; supplier_cost_atoms: string }),
  expected?: SupplierReceiptTarget,
) {
  const targets = await findSupplierReceiptTargetsInTx(tx, receipt);
  const [match] = targets;
  const closed = await findClosedSupplierReceiptTargetsInTx(tx, receipt);
  const [terminal] = closed;
  if (
    targets.length > 1 ||
    closed.length > 1 ||
    (terminal &&
      match &&
      (terminal.request_id !== match.request_id || terminal.attempt_id !== match.attempt_id))
  ) {
    return { status: "identity_conflict" as const };
  }
  const candidate = match ?? terminal;
  if (!candidate) return { status: "awaiting_match" as const };
  if (
    expected &&
    (expected.request_id !== candidate.request_id || expected.attempt_id !== candidate.attempt_id)
  )
    return { status: "identity_conflict" as const };
  if (!match && terminal) {
    const agrees =
      receipt.verdict === "FINAL"
        ? terminal.state === "SETTLED" && terminal.recorded_atoms === receipt.supplier_cost_atoms
        : terminal.state === "RELEASED";
    return {
      status: agrees ? ("matched_terminal" as const) : ("settled_amount_mismatch" as const),
    };
  }
  return { status: "matched" as const, target: candidate };
}

export function createReconciliationDiscovery(db: SQL) {
  return {
    async claimReconciliationPoll(
      scope: {
        account_id: string;
        channel_id: string;
        currency: string;
        notification_source?: string;
      },
      intervalMs: number,
      maxIntervalMs = intervalMs,
    ) {
      return db.begin(async (tx) => {
        const [notified] = scope.notification_source
          ? await tx<(SupplierReceiptTarget & { provider_request_id: string })[]>`
          WITH notifications AS (
            SELECT DISTINCT provider_request_id FROM public.supplier_receipt_inbox
            WHERE source=${scope.notification_source} AND status='PENDING'
              AND supplier_cost_atoms IS NULL AND match_until>now()
              AND account_id=${scope.account_id}::uuid AND channel_id=${scope.channel_id}::uuid
              AND currency=${scope.currency}
          )
          SELECT h.request_id, a->>'attempt_id' AS attempt_id, n.provider_request_id
          FROM notifications n
          CROSS JOIN LATERAL (SELECT jsonb_build_object('account_id', ${scope.account_id.toLowerCase()}::text,
            'channel_id', ${scope.channel_id.toLowerCase()}::text, 'currency', ${scope.currency}::text,
            'provider_request_id', n.provider_request_id) AS identity) x
          JOIN public.billing_holds h ON h.supplier_holds @? '$[*].provider_request_id'
            AND h.supplier_holds @> jsonb_build_array(x.identity)
          CROSS JOIN LATERAL jsonb_array_elements(h.supplier_holds) a
          LEFT JOIN public.billing_reconciliation_polls p ON p.attempt_id::text=a->>'attempt_id'
          WHERE a @> x.identity AND a->>'state' IN ('SETTLED','RELEASED')
            AND a->>'attempt_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            AND (p.next_at IS NULL OR p.next_at<=now())
            AND NOT EXISTS (SELECT 1 FROM public.billing_reconciliation_receipts r WHERE r.attempt_id::text=a->>'attempt_id')
          ORDER BY COALESCE(p.next_at, h.reconciliation_started_at, h.created_at), h.created_at, h.request_id
          LIMIT 1 FOR NO KEY UPDATE OF h SKIP LOCKED
        `
          : [];
        const [pending] = notified
          ? []
          : await tx<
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
          ORDER BY EXISTS (
            SELECT 1 FROM public.supplier_receipt_inbox i
            WHERE i.status = 'PENDING' AND i.supplier_cost_atoms IS NULL
              AND i.account_id = ${scope.account_id}::uuid AND i.channel_id = ${scope.channel_id}::uuid
              AND i.currency = ${scope.currency} AND i.provider_request_id = a->>'provider_request_id'
          ) DESC, COALESCE(p.next_at, h.reconciliation_started_at, h.created_at), h.created_at, h.request_id
          LIMIT 1 FOR NO KEY UPDATE OF h SKIP LOCKED
        `;
        const candidate = notified ?? pending;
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
  };
}
