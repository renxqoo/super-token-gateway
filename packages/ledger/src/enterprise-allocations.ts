import type { SQL } from "bun";
import { DomainError, SERVICE_POINTS } from "@gateway/kernel";
import { insertJournalLines, parseAtoms, type JournalLine, type LotRow } from "./funds.ts";

type EnterpriseWallet = { id: string; currency: string };
type EnterpriseMember = {
  user_id: string;
  revoked_at: Date | null;
  suspended: boolean;
  source_revision: number;
};
type Allocation = {
  id: string;
  member_id: string;
  actor_id: string;
  amount_atoms: string;
  expires_at: Date | null;
  reason: string;
  revocation_id: string | null;
  revoked_by: string | null;
  revocation_reason: string | null;
};
type ListedAllocation = Pick<
  Allocation,
  "id" | "member_id" | "amount_atoms" | "expires_at" | "reason"
> & {
  created_at: Date;
  status: "ACTIVE" | "REVOKED" | "EXPIRED";
  available_atoms: string;
  reserved_atoms: string;
  spent_atoms: string;
};
type AllocationPageRow = (ListedAllocation | { id: null }) & {
  total: number;
  total_granted_atoms: string | null;
};
type MemberQuotaSnapshot = {
  currency: string;
  items: {
    member_id: string;
    available_atoms: string;
    spent_atoms: string;
    total_granted_atoms: string;
  }[];
};

async function lockEnterpriseWallet(tx: SQL, billingAccountId: string): Promise<EnterpriseWallet> {
  const [wallet] = await tx<EnterpriseWallet[]>`
    SELECT w.id, w.currency FROM public.wallets w
    JOIN public.billing_accounts a ON a.id = w.billing_account_id AND a.currency = w.currency
    WHERE a.id = ${billingAccountId} FOR NO KEY UPDATE OF w
  `;
  if (!wallet) throw new DomainError("wallet_not_found", "Billing account wallet does not exist");
  return wallet;
}

async function requireEnterpriseAccount(tx: SQL, billingAccountId: string): Promise<void> {
  const [row] = await tx`
    SELECT 1 FROM public.enterprise_accounts WHERE billing_account_id = ${billingAccountId}
  `;
  if (!row) throw new DomainError("not_found", "Enterprise billing account does not exist");
}

async function requireActiveActor(tx: SQL, accountId: string, userId: string): Promise<void> {
  const [member] = await tx`
    SELECT 1 FROM public.enterprise_members WHERE billing_account_id = ${accountId} AND user_id = ${userId}
      AND revoked_at IS NULL AND NOT suspended
  `;
  if (!member)
    throw new DomainError("member_not_active", "Allocation actor is not an active member");
}

async function lockAllocationOperation(tx: SQL, operationId: string) {
  await tx`SELECT pg_advisory_xact_lock(88421013, hashtext(${operationId}::uuid::text))`;
}

async function requireUnusedOperation(tx: SQL, operationId: string): Promise<void> {
  const [used] = await tx`
    SELECT 1 FROM public.enterprise_allocations WHERE id = ${operationId} OR revocation_id = ${operationId}
  `;
  if (used) throw new DomainError("idempotency_conflict", "Allocation operation ID is in use");
}

function lotTransferJournal(
  wallet: EnterpriseWallet,
  source: string,
  destination: string,
  amount: bigint,
  reference: string,
): JournalLine[] {
  const entry = {
    journal_id: crypto.randomUUID(),
    side: "CUSTOMER",
    entity_id: wallet.id,
    request_id: null,
    reference,
    kind: "ADJUST",
    currency: wallet.currency,
  } as const;
  return [
    { ...entry, ordinal: 0, account: `lot:${source}:available`, atoms: -amount },
    { ...entry, ordinal: 1, account: `lot:${destination}:available`, atoms: amount },
  ];
}

export async function readEnterpriseFunding(tx: SQL, candidates: readonly LotRow[]) {
  const allocationIds = [
    ...new Set(candidates.flatMap((lot) => lot.enterprise_allocation_id ?? [])),
  ];
  const childLotIds = candidates
    .filter((lot) => lot.enterprise_allocation_id !== null)
    .map((lot) => lot.id);
  const [rows, sourceOrderRows] = await Promise.all([
    allocationIds.length
      ? tx<{ id: string; member_id: string; expires_at: Date | null }[]>`
          SELECT a.id, a.member_id, a.expires_at
          FROM public.enterprise_allocations a JOIN public.enterprise_members m ON m.id = a.member_id
          WHERE a.id = ANY(${allocationIds}::uuid[])
            AND a.revoked_at IS NULL AND m.revoked_at IS NULL AND NOT m.suspended
            AND (a.expires_at IS NULL OR a.expires_at > statement_timestamp())
          ORDER BY a.issued_order
        `
      : Promise.resolve([]),
    childLotIds.length
      ? tx<{ id: string }[]>`
          SELECT l.id
          FROM public.wallet_lots l
          JOIN public.wallet_lots src ON src.id = l.enterprise_source_lot_id
          WHERE l.id = ANY(${childLotIds}::uuid[])
          ORDER BY src.created_at ASC, src.id ASC, l.id ASC
        `
      : Promise.resolve([]),
  ]);
  const allocations = new Map(rows.map((row, rank) => [row.id, { ...row, rank }]));
  const sourceRanks = new Map(sourceOrderRows.map((row, rank) => [row.id, rank]));
  return (lots: readonly LotRow[], memberId: string | null, pointsFirst = false) => {
    if (!memberId) return lots.filter((lot) => lot.enterprise_allocation_id === null);
    return lots
      .flatMap((lot) => {
        const allocation = lot.enterprise_allocation_id
          ? allocations.get(lot.enterprise_allocation_id)
          : undefined;
        if (allocation?.member_id !== memberId) return [];
        const expiry = Math.min(
          allocation.expires_at?.getTime() ?? Number.MAX_SAFE_INTEGER,
          lot.expires_at_ms ?? Number.MAX_SAFE_INTEGER,
        );
        return [
          {
            lot,
            expiry,
            rank: allocation.rank,
            sourceRank: sourceRanks.get(lot.id) ?? Number.MAX_SAFE_INTEGER,
          },
        ];
      })
      .sort((a, b) =>
        pointsFirst
          ? (a.lot.kind === "GRANT" ? 0 : 1) - (b.lot.kind === "GRANT" ? 0 : 1) ||
            a.lot.priority - b.lot.priority ||
            a.expiry - b.expiry ||
            a.rank - b.rank ||
            a.sourceRank - b.sourceRank
          : a.expiry - b.expiry ||
            a.rank - b.rank ||
            a.lot.priority - b.lot.priority ||
            a.sourceRank - b.sourceRank,
      )
      .map(({ lot }) => lot);
  };
}

export async function returnClosedEnterpriseAllocations(
  tx: SQL,
  walletIds: readonly string[],
  outJournals?: JournalLine[],
): Promise<number> {
  if (walletIds.length === 0) return 0;
  const closed = await tx<
    {
      id: string;
      wallet_id: string;
      currency: string;
      source_id: string;
      allocation_id: string;
      amount_atoms: string;
    }[]
  >`
    SELECT l.id, l.wallet_id, w.currency, l.enterprise_source_lot_id AS source_id,
      a.id AS allocation_id, l.available_atoms::text AS amount_atoms
    FROM public.enterprise_allocations a
    JOIN public.enterprise_members m ON m.id = a.member_id
    JOIN public.wallet_lots l ON l.enterprise_allocation_id = a.id AND l.wallet_id = a.wallet_id
    JOIN public.wallets w ON w.id = l.wallet_id
    WHERE a.wallet_id = ANY(${walletIds}::uuid[]) AND l.available_atoms > 0
      AND (l.expires_at IS NULL OR l.expires_at > statement_timestamp())
      AND (a.revoked_at IS NOT NULL OR m.revoked_at IS NOT NULL OR a.expires_at <= statement_timestamp())
    ORDER BY l.id FOR NO KEY UPDATE OF l
  `;
  const journals: JournalLine[] = outJournals ?? [];
  for (const lot of closed) {
    await tx`
      UPDATE public.wallet_lots SET available_atoms = 0, issued_atoms = issued_atoms - ${lot.amount_atoms}::numeric
      WHERE id = ${lot.id}
    `;
    const restored = await tx`
      UPDATE public.wallet_lots SET available_atoms = available_atoms + ${lot.amount_atoms}::numeric,
        issued_atoms = issued_atoms + ${lot.amount_atoms}::numeric
      WHERE id = ${lot.source_id} AND wallet_id = ${lot.wallet_id}
        AND enterprise_allocation_id IS NULL RETURNING id
    `;
    if (!restored.length)
      throw new Error("Enterprise allocation source lot does not belong to the wallet");
    journals.push(
      ...lotTransferJournal(
        { id: lot.wallet_id, currency: lot.currency },
        lot.id,
        lot.source_id,
        BigInt(lot.amount_atoms),
        `enterprise-allocation-return:${lot.allocation_id}`,
      ),
    );
  }
  if (!outJournals) await insertJournalLines(tx, journals);
  return closed.length;
}

export function createEnterpriseAllocationOperations(
  db: SQL,
  onAccountChanged?: (billingAccountId: string) => void,
) {
  const availableAllocationLot = () => db`a.revoked_at IS NULL AND m.revoked_at IS NULL
    AND (a.expires_at IS NULL OR a.expires_at > statement_timestamp())
    AND (l.expires_at IS NULL OR l.expires_at > statement_timestamp())`;
  return {
    async enableEnterpriseAllocations(billingAccountId: string) {
      const result = await db.begin(async (tx) => {
        const [account] = await tx`
          SELECT 1 FROM public.billing_accounts WHERE id = ${billingAccountId}
            AND external_ref LIKE 'console:org:%' FOR NO KEY UPDATE
        `;
        if (!account) throw new DomainError("not_found", "Console billing account does not exist");
        await tx`
          SELECT id FROM public.wallets WHERE billing_account_id = ${billingAccountId}
          ORDER BY id FOR NO KEY UPDATE
        `;
        const [enabled] = await tx`
          SELECT 1 FROM public.enterprise_accounts WHERE billing_account_id = ${billingAccountId}
        `;
        if (enabled) return { enabled: true };
        const [activeLease] = await tx`
          SELECT 1 FROM public.wallet_leases l JOIN public.wallets w ON w.id = l.wallet_id
          WHERE w.billing_account_id = ${billingAccountId} AND l.state = 'ACTIVE' LIMIT 1
        `;
        if (activeLease) throw new DomainError("active_wallet_leases", "Wallet leases must drain");
        await tx`INSERT INTO public.enterprise_accounts (billing_account_id) VALUES (${billingAccountId})`;
        return { enabled: true };
      });
      onAccountChanged?.(billingAccountId);
      return result;
    },

    async applyEnterpriseMember(input: {
      billing_account_id: string;
      member_id: string;
      user_id: string;
      active: boolean;
      suspended?: boolean;
      source_revision?: number;
    }) {
      const result = await db.begin(async (tx) => {
        const wallet = await lockEnterpriseWallet(tx, input.billing_account_id);
        await requireEnterpriseAccount(tx, input.billing_account_id);
        const [member] = await tx<EnterpriseMember[]>`
          INSERT INTO public.enterprise_members AS m (id, billing_account_id, user_id, revoked_at, suspended, source_revision)
          VALUES (${input.member_id}, ${input.billing_account_id}, ${input.user_id},
            CASE WHEN ${input.active} THEN NULL ELSE clock_timestamp() END, ${input.suspended ?? false}, ${input.source_revision ?? 1})
          ON CONFLICT (id) DO UPDATE SET revoked_at = COALESCE(m.revoked_at, EXCLUDED.revoked_at),
            suspended = EXCLUDED.suspended, source_revision = EXCLUDED.source_revision
          WHERE m.billing_account_id = EXCLUDED.billing_account_id AND m.user_id = EXCLUDED.user_id
            AND (NOT ${input.active} OR m.revoked_at IS NULL)
            AND (m.source_revision < EXCLUDED.source_revision OR (
              m.source_revision = EXCLUDED.source_revision AND m.suspended = EXCLUDED.suspended
              AND (m.revoked_at IS NULL) = (EXCLUDED.revoked_at IS NULL)
            ))
          RETURNING user_id, revoked_at, suspended, source_revision
        `;
        if (!member) throw new DomainError("member_not_active", "Membership cannot be reused");
        if (!input.active) await returnClosedEnterpriseAllocations(tx, [wallet.id]);
        return {
          member_id: input.member_id,
          active: member.revoked_at === null,
          suspended: member.suspended,
          source_revision: member.source_revision,
        };
      });
      onAccountChanged?.(input.billing_account_id);
      return result;
    },

    async allocateEnterpriseFunds(input: {
      billing_account_id: string;
      operation_id: string;
      member_id: string;
      actor_id: string;
      amount_atoms: string;
      expires_at: string | null;
      reason: string;
      replay_only?: boolean;
    }) {
      const amount = parseAtoms(input.amount_atoms);
      const expires = input.expires_at ? new Date(input.expires_at) : null;
      if (amount === null || amount <= 0n) {
        throw new DomainError("invalid_amount", "Allocation amount must be positive");
      }
      if (expires && (!Number.isFinite(expires.getTime()) || expires.getTime() % 60_000 !== 0)) {
        throw new DomainError("invalid_expiry", "Allocation expiry must be a valid whole minute");
      }
      const result = await db.begin(async (tx) => {
        await lockAllocationOperation(tx, input.operation_id);
        const wallet = await lockEnterpriseWallet(tx, input.billing_account_id);
        await requireEnterpriseAccount(tx, input.billing_account_id);
        await requireActiveActor(tx, input.billing_account_id, input.actor_id);
        const [previous] = await tx<Allocation[]>`
          SELECT id, member_id, actor_id, amount_atoms::text, expires_at, reason
          FROM public.enterprise_allocations WHERE billing_account_id = ${input.billing_account_id}
            AND id = ${input.operation_id}
        `;
        if (previous) {
          if (
            previous.member_id !== input.member_id ||
            previous.actor_id !== input.actor_id ||
            previous.amount_atoms !== amount.toString() ||
            previous.expires_at?.getTime() !== expires?.getTime() ||
            previous.reason !== input.reason
          ) {
            throw new DomainError(
              "idempotency_conflict",
              "Allocation operation has a different intent",
            );
          }
          return { ...previous, available_atoms: previous.amount_atoms, replayed: true };
        }
        if (input.replay_only) throw new DomainError("not_found", "Allocation does not exist");
        await requireUnusedOperation(tx, input.operation_id);
        const [member] = await tx<EnterpriseMember[]>`
          SELECT user_id, revoked_at, suspended, source_revision FROM public.enterprise_members
          WHERE billing_account_id = ${input.billing_account_id} AND id = ${input.member_id}
        `;
        if (!member || member.revoked_at || member.suspended) {
          throw new DomainError("member_not_active", "Membership is not active");
        }
        const [time] = await tx<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
        if (expires && expires <= time!.now) {
          throw new DomainError("invalid_expiry", "Allocation expiry must be in the future");
        }
        await returnClosedEnterpriseAllocations(tx, [wallet.id]);
        const sources = await tx<{ id: string; available_atoms: string }[]>`
          SELECT id, available_atoms::text FROM public.wallet_lots
          WHERE wallet_id = ${wallet.id}
            AND (expires_at IS NULL OR expires_at > statement_timestamp())
            AND enterprise_allocation_id IS NULL AND available_atoms > 0
          ORDER BY
            ${wallet.currency === SERVICE_POINTS ? tx`CASE WHEN kind = 'GRANT' THEN 0 ELSE 1 END, priority ASC, expires_at ASC NULLS LAST,` : tx``}
            created_at, id FOR NO KEY UPDATE
        `;
        let remaining = amount;
        const segments: { source: string; id: string; atoms: bigint }[] = [];
        for (const source of sources) {
          if (remaining === 0n) break;
          const available = BigInt(source.available_atoms);
          const atoms = remaining < available ? remaining : available;
          segments.push({ source: source.id, id: crypto.randomUUID(), atoms });
          remaining -= atoms;
        }
        if (remaining > 0n) {
          throw new DomainError("allocation_insufficient_funds", "Insufficient assignable funds");
        }
        const [allocation] = await tx<Allocation[]>`
          INSERT INTO public.enterprise_allocations (
            id, billing_account_id, member_id, actor_id, wallet_id, amount_atoms, expires_at, reason
          ) VALUES (
            ${input.operation_id}, ${input.billing_account_id}, ${input.member_id}, ${input.actor_id},
            ${wallet.id}, ${amount.toString()}::numeric, ${expires}::timestamptz, ${input.reason}
          )
          RETURNING id, member_id, actor_id, amount_atoms::text, expires_at, reason
        `;
        const journals: JournalLine[] = [];
        for (const segment of segments) {
          const atoms = segment.atoms.toString();
          await tx`
            UPDATE public.wallet_lots SET available_atoms = available_atoms - ${atoms}::numeric,
              issued_atoms = issued_atoms - ${atoms}::numeric
            WHERE id = ${segment.source}
          `;
          await tx`
            INSERT INTO public.wallet_lots (
              id, wallet_id, external_ref, kind, priority, models, operations, expires_at,
              issued_atoms, available_atoms, enterprise_allocation_id, enterprise_source_lot_id
            )
            SELECT ${segment.id}, wallet_id, ${`enterprise-allocation:${segment.id}`},
              kind, priority, models, operations, expires_at,
              ${atoms}::numeric, ${atoms}::numeric, ${input.operation_id}, id
            FROM public.wallet_lots WHERE id = ${segment.source}
          `;
          journals.push(
            ...lotTransferJournal(
              wallet,
              segment.source,
              segment.id,
              segment.atoms,
              `enterprise-allocation:${input.operation_id}`,
            ),
          );
        }
        await insertJournalLines(tx, journals);
        return { ...allocation, available_atoms: amount.toString(), replayed: false };
      });
      onAccountChanged?.(input.billing_account_id);
      return result;
    },

    async revokeEnterpriseAllocation(input: {
      billing_account_id: string;
      allocation_id: string;
      operation_id: string;
      actor_id: string;
      reason: string;
      excluded_member_id?: string;
    }) {
      const result = await db.begin(async (tx) => {
        await lockAllocationOperation(tx, input.operation_id);
        const wallet = await lockEnterpriseWallet(tx, input.billing_account_id);
        await requireActiveActor(tx, input.billing_account_id, input.actor_id);
        const [previous] = await tx<(Allocation & { wallet_id: string })[]>`
          SELECT id, member_id, wallet_id, revocation_id, revoked_by, revocation_reason FROM public.enterprise_allocations
          WHERE billing_account_id = ${input.billing_account_id} AND id = ${input.allocation_id}
        `;
        if (!previous || previous.wallet_id !== wallet.id) {
          throw new DomainError("not_found", "Allocation does not exist");
        }
        if (previous.member_id === input.excluded_member_id) {
          throw new DomainError("not_found", "Allocation does not exist");
        }
        if (previous.revocation_id) {
          if (
            previous.revocation_id !== input.operation_id ||
            previous.revoked_by !== input.actor_id ||
            previous.revocation_reason !== input.reason
          ) {
            throw new DomainError("idempotency_conflict", "Allocation is already revoked");
          }
          return {
            id: input.allocation_id,
            operation_id: input.operation_id,
            revoked: true,
            replayed: true,
          };
        }
        await requireUnusedOperation(tx, input.operation_id);
        await tx`
          UPDATE public.enterprise_allocations SET revoked_at = clock_timestamp(),
            revocation_id = ${input.operation_id}, revoked_by = ${input.actor_id},
            revocation_reason = ${input.reason}
          WHERE id = ${input.allocation_id}
        `;
        await returnClosedEnterpriseAllocations(tx, [wallet.id]);
        return {
          id: input.allocation_id,
          operation_id: input.operation_id,
          revoked: true,
          replayed: false,
        };
      });
      onAccountChanged?.(input.billing_account_id);
      return result;
    },

    async getEnterpriseBalance(billingAccountId: string, memberId?: string, selfMemberId?: string) {
      const [row] = await db`
        SELECT w.currency,
          coalesce(sum(l.available_atoms) FILTER (
            WHERE (l.expires_at IS NULL OR l.expires_at > statement_timestamp())
              AND (a.id IS NULL OR a.revoked_at IS NOT NULL OR m.revoked_at IS NOT NULL
                OR a.expires_at <= statement_timestamp())
          ), 0)::text AS assignable_atoms,
          coalesce(sum(l.available_atoms) FILTER (
            WHERE a.id IS NOT NULL AND ${availableAllocationLot()}
              AND (${memberId ?? null}::uuid IS NULL OR a.member_id = ${memberId ?? null})
          ), 0)::text AS member_available_atoms,
          coalesce(sum(l.reserved_atoms) FILTER (
            WHERE a.id IS NOT NULL AND (${memberId ?? null}::uuid IS NULL OR a.member_id = ${memberId ?? null})
          ), 0)::text AS member_reserved_atoms,
          coalesce(sum(l.spent_atoms) FILTER (
            WHERE a.id IS NOT NULL AND (${memberId ?? null}::uuid IS NULL OR a.member_id = ${memberId ?? null})
          ), 0)::text AS member_spent_atoms,
          coalesce(sum(l.available_atoms) FILTER (
            WHERE ${selfMemberId ?? null}::uuid IS NOT NULL
              AND a.id IS NOT NULL AND ${availableAllocationLot()}
              AND a.member_id = ${selfMemberId ?? null}::uuid
          ), 0)::text AS self_member_available_atoms,
          coalesce(sum(l.reserved_atoms) FILTER (
            WHERE ${selfMemberId ?? null}::uuid IS NOT NULL
              AND a.id IS NOT NULL AND a.member_id = ${selfMemberId ?? null}::uuid
          ), 0)::text AS self_member_reserved_atoms,
          coalesce(sum(l.spent_atoms) FILTER (
            WHERE ${selfMemberId ?? null}::uuid IS NOT NULL
              AND a.id IS NOT NULL AND a.member_id = ${selfMemberId ?? null}::uuid
          ), 0)::text AS self_member_spent_atoms
        FROM public.wallets w JOIN public.billing_accounts p
          ON p.id = w.billing_account_id AND p.currency = w.currency
        JOIN public.enterprise_accounts e ON e.billing_account_id = p.id
        LEFT JOIN public.wallet_lots l ON l.wallet_id = w.id
        LEFT JOIN public.enterprise_allocations a ON a.id = l.enterprise_allocation_id
        LEFT JOIN public.enterprise_members m ON m.id = a.member_id
        WHERE p.id = ${billingAccountId}
        GROUP BY w.id
      `;
      if (!row) throw new DomainError("not_found", "Enterprise wallet does not exist");
      const {
        assignable_atoms: assignable,
        self_member_available_atoms: selfAvail,
        self_member_reserved_atoms: selfReserved,
        self_member_spent_atoms: selfSpent,
        ...scoped
      } = row;
      if (memberId) return scoped;
      return {
        ...scoped,
        assignable_atoms: assignable,
        enterprise_total_available_atoms: (
          BigInt(assignable) + BigInt(scoped.member_available_atoms)
        ).toString(),
        ...(selfMemberId
          ? {
              self_member_available_atoms: selfAvail,
              self_member_reserved_atoms: selfReserved,
              self_member_spent_atoms: selfSpent,
            }
          : {}),
      };
    },

    async getEnterpriseAllocationOperation(
      billingAccountId: string,
      operationId: string,
      memberId?: string,
    ) {
      const [row] = await db`
        SELECT a.id, a.amount_atoms::text, a.member_id, a.expires_at,
          CASE WHEN a.revocation_id = ${operationId} THEN 'REVOKE' ELSE 'GRANT' END AS operation,
          coalesce(sum(l.available_atoms) FILTER (
            WHERE ${availableAllocationLot()}
          ), 0)::text AS available_atoms
        FROM public.enterprise_allocations a
        JOIN public.enterprise_members m ON m.id = a.member_id
        JOIN public.wallet_lots l ON l.enterprise_allocation_id = a.id
        WHERE a.billing_account_id = ${billingAccountId}
          AND (a.id = ${operationId} OR a.revocation_id = ${operationId})
          AND (${memberId ?? null}::uuid IS NULL OR a.member_id = ${memberId ?? null})
        GROUP BY a.id
      `;
      if (!row)
        throw new DomainError("not_found", "Enterprise allocation operation does not exist");
      return { ...row, operation_id: operationId, status: "APPLIED" };
    },

    async listEnterpriseSettlementOverruns(
      billingAccountId: string | null,
      limit: number,
      offset: number,
      from: string | null = null,
      to: string | null = null,
    ) {
      const scope = db`
        FROM public.enterprise_settlement_overruns
        WHERE (${billingAccountId}::uuid IS NULL OR billing_account_id = ${billingAccountId})
          AND (${from}::timestamptz IS NULL OR created_at >= ${from}::timestamptz)
          AND (${to}::timestamptz IS NULL OR created_at < ${to}::timestamptz)
      `;
      const [items, [countRow], summaryRows] = await Promise.all([
        db`
          SELECT request_id, billing_account_id, member_id, currency, authorized_atoms::text,
            actual_atoms::text, (actual_atoms - authorized_atoms)::text AS overrun_atoms, created_at
          ${scope}
          ORDER BY created_at DESC, request_id DESC LIMIT ${limit} OFFSET ${offset}
        `,
        db<{ total: number }[]>`SELECT count(*)::int AS total ${scope}`,
        db<{ currency: string; count: number; total_overrun_atoms: string }[]>`
          SELECT currency, count(*)::int AS count,
            coalesce(sum(actual_atoms - authorized_atoms), 0)::text AS total_overrun_atoms
          ${scope}
          GROUP BY currency
          ORDER BY currency ASC
        `,
      ]);
      return {
        items,
        total: Number(countRow?.total ?? 0),
        limit,
        offset,
        summary_by_currency: summaryRows.map((row) => ({
          currency: row.currency,
          count: Number(row.count),
          total_overrun_atoms: row.total_overrun_atoms,
        })),
      };
    },

    async getEnterpriseMemberQuotas(billingAccountId: string, memberIds: string[]) {
      const [result] = await db<MemberQuotaSnapshot[]>`
        SELECT b.currency, coalesce(jsonb_agg(quota) FILTER (WHERE quota.member_id IS NOT NULL), '[]') AS items
        FROM public.billing_accounts b
        JOIN public.enterprise_accounts e ON e.billing_account_id = b.id
        LEFT JOIN public.wallets w ON w.billing_account_id = b.id AND w.currency = b.currency
        LEFT JOIN LATERAL (
          SELECT member_id, sum(available_atoms)::text AS available_atoms,
            sum(spent_atoms)::text AS spent_atoms, sum(amount_atoms)::text AS total_granted_atoms
          FROM (
            SELECT a.member_id, a.amount_atoms,
              coalesce(sum(l.available_atoms) FILTER (WHERE ${availableAllocationLot()}), 0) AS available_atoms,
              coalesce(sum(l.spent_atoms), 0) AS spent_atoms
            FROM public.enterprise_allocations a
            JOIN public.enterprise_members m ON m.id = a.member_id
            JOIN public.wallet_lots l ON l.enterprise_allocation_id = a.id
            WHERE a.billing_account_id = b.id AND a.wallet_id = w.id AND a.member_id = ANY(${memberIds}::uuid[])
            GROUP BY a.id
          ) allocation_totals
          GROUP BY member_id
        ) quota ON true
        WHERE b.id = ${billingAccountId}::uuid
        GROUP BY b.id
      `;
      if (!result) throw new DomainError("not_found", "Enterprise billing account does not exist");
      return result;
    },

    async getEnterpriseAllocations(input: {
      billing_account_id: string;
      member_id?: string;
      member_ids?: string[];
      limit: number;
      offset: number;
    }) {
      const [account] = await db<{ currency: string; wallet_id: string | null }[]>`
        SELECT b.currency, w.id AS wallet_id
        FROM public.billing_accounts b
        JOIN public.enterprise_accounts e ON e.billing_account_id = b.id
        LEFT JOIN public.wallets w ON w.billing_account_id = b.id AND w.currency = b.currency
        WHERE b.id = ${input.billing_account_id}::uuid
      `;
      if (!account) throw new DomainError("not_found", "Enterprise billing account does not exist");
      if (!account.wallet_id || (input.member_ids && input.member_ids.length === 0)) {
        return {
          currency: account.currency,
          items: [],
          total: 0,
          ...(input.member_id && { total_granted_atoms: "0" }),
          limit: input.limit,
          offset: input.offset,
        };
      }
      const memberIdsClause = input.member_ids
        ? db`AND a.member_id = ANY(${input.member_ids}::uuid[])`
        : db``;
      const now = db`statement_timestamp()`;
      const effectiveExpiry = db`least(a.expires_at,
        CASE WHEN count(*) FILTER (WHERE l.expires_at IS NULL) = 0 THEN max(l.expires_at) END
      )`;
      const scope = db`a.billing_account_id = ${input.billing_account_id}::uuid
        AND a.wallet_id = ${account.wallet_id}::uuid
        AND (${input.member_id ?? null}::uuid IS NULL OR a.member_id = ${input.member_id ?? null}::uuid)
        ${memberIdsClause}`;
      const rows = await db<AllocationPageRow[]>`
        SELECT page.*, counts.total, counts.total_granted_atoms
        FROM (
          SELECT count(*)::int AS total,
            CASE WHEN ${input.member_id ?? null}::uuid IS NOT NULL
              THEN coalesce(sum(a.amount_atoms), 0)::text END AS total_granted_atoms
          FROM public.enterprise_allocations a
          JOIN public.enterprise_members m ON m.id = a.member_id
          WHERE ${scope}
            AND EXISTS (SELECT 1 FROM public.wallet_lots l WHERE l.enterprise_allocation_id = a.id)
        ) counts LEFT JOIN LATERAL (
          SELECT a.id, a.member_id, a.amount_atoms::text, ${effectiveExpiry} AS expires_at, a.created_at, a.reason,
            CASE WHEN a.revoked_at IS NOT NULL OR m.revoked_at IS NOT NULL THEN 'REVOKED'
              WHEN ${effectiveExpiry} <= ${now} THEN 'EXPIRED' ELSE 'ACTIVE' END AS status,
            coalesce(sum(l.available_atoms) FILTER (
              WHERE ${availableAllocationLot()}
            ), 0)::text AS available_atoms,
            coalesce(sum(l.reserved_atoms), 0)::text AS reserved_atoms,
            coalesce(sum(l.spent_atoms), 0)::text AS spent_atoms
          FROM public.enterprise_allocations a
          JOIN public.enterprise_members m ON m.id = a.member_id
          JOIN public.wallet_lots l ON l.enterprise_allocation_id = a.id
          WHERE ${scope}
          GROUP BY a.id, m.revoked_at
          ORDER BY a.created_at DESC, a.id DESC LIMIT ${input.limit} OFFSET ${input.offset}
        ) page ON true
        ORDER BY page.created_at DESC, page.id DESC
      `;
      return {
        currency: account.currency,
        items: rows.flatMap((row) => {
          if (row.id === null) return [];
          const { total: _total, total_granted_atoms: _granted, ...item } = row;
          return [item];
        }),
        total: Number(rows[0]?.total ?? 0),
        ...(input.member_id && { total_granted_atoms: rows[0]?.total_granted_atoms ?? "0" }),
        limit: input.limit,
        offset: input.offset,
      };
    },

    async sweepClosedEnterpriseAllocations(limit = 128): Promise<number> {
      const candidates = await db<{ wallet_id: string }[]>`
        SELECT DISTINCT a.wallet_id
        FROM public.enterprise_allocations a
        JOIN public.enterprise_members m ON m.id = a.member_id
        JOIN public.wallet_lots l ON l.enterprise_allocation_id = a.id AND l.available_atoms > 0
        WHERE (l.expires_at IS NULL OR l.expires_at > statement_timestamp())
          AND (a.revoked_at IS NOT NULL OR m.revoked_at IS NOT NULL OR a.expires_at <= statement_timestamp())
        ORDER BY a.wallet_id LIMIT ${limit}
      `;
      if (!candidates.length) return 0;
      return db.begin(async (tx) => {
        const locked = await tx<{ id: string }[]>`
          SELECT id FROM public.wallets WHERE id = ANY(${candidates.map((w) => w.wallet_id)}::uuid[])
          ORDER BY id FOR NO KEY UPDATE SKIP LOCKED
        `;
        return returnClosedEnterpriseAllocations(
          tx,
          locked.map((w) => w.id),
        );
      });
    },
  };
}
