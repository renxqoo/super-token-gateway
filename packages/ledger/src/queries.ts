import type { SQL } from "bun";
import {
  POINTS_BONUS_REFUND_REFERENCE_PREFIX,
  POINTS_REFUND_REFERENCE_PREFIX,
  SERVICE_POINTS,
} from "@gateway/kernel";
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gte,
  inArray,
  lt,
  or,
  sql,
  type SQL as DrizzleSQL,
} from "drizzle-orm";
import { billingCharges, billingHolds, createDrizzle, ledgerEntries, wallets } from "./schema.ts";
import { effectiveChargeLotAllocationsSql } from "./charge-lot-allocations.ts";
import { chargeSettlementBasisSelect } from "./charge-settlement-basis.ts";
import { reviewedSupplierCost, reviewedSupplierCostDrizzle } from "./supplier-overrun.ts";
import { getFinanceSummary, type FinanceSummaryFilter } from "./finance-summary.ts";
import { getCustomerPeriodStatement, getSupplierPeriodStatement } from "./finance-statements.ts";
import type {
  CustomerPeriodStatementFilter,
  FundingOperationRecord,
  SupplierPeriodStatementFilter,
} from "./types.ts";

const pointsRefundReferencePattern =
  `^(${POINTS_REFUND_REFERENCE_PREFIX}|${POINTS_BONUS_REFUND_REFERENCE_PREFIX})` +
  "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

function requestIdBoundary(time: Date): string {
  const timestamp = time.getTime();
  if (!Number.isFinite(timestamp) || timestamp < 0 || timestamp > 0xffffffffffff) {
    throw new Error("The report timestamp is out of UUIDv7 range");
  }
  const hex = timestamp.toString(16).padStart(12, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8)}-7000-8000-000000000000`;
}

type LedgerListCursor = {
  before_created_at: string;
  before_id: string;
};

type LedgerEntryListCursor = {
  before_created_at: string;
  before_journal_id: string;
  before_ordinal: number;
};

function nextLedgerCursor(
  rows: { id: string; cursor_created_at?: string }[],
  limit: number,
): LedgerListCursor | null {
  if (rows.length <= limit) return null;
  rows.pop();
  const tail = rows.at(-1);
  if (!tail?.cursor_created_at) throw new Error("Ledger cursor timestamp is missing");
  return { before_created_at: tail.cursor_created_at, before_id: tail.id };
}

function reviewedSupplierCostExpression() {
  return reviewedSupplierCostDrizzle(billingHolds.supplierHolds, billingCharges.selectedAttemptId);
}

function convertedSupplierCostExpression() {
  const effectiveSupplierCost = sql`coalesce(${reviewedSupplierCostExpression()}, ${billingCharges.supplierCostAtoms})`;
  const fallbackRatedAt = sql`coalesce(${billingHolds.createdAt}, ${billingCharges.createdAt})`;
  const ratedAt = sql`coalesce(
    (${billingCharges.pricingSnapshot}->'supplier'->>'rated_at')::timestamptz,
    (${billingCharges.pricingSnapshot}->'customer'->>'rated_at')::timestamptz,
    ${fallbackRatedAt}
  )`;
  return sql<string | null>`CASE
    WHEN ${effectiveSupplierCost} = 0
      OR ${billingCharges.supplierCurrency} IS NULL
      OR ${billingCharges.supplierCurrency} = ${billingCharges.currency}
    THEN ${effectiveSupplierCost}::text
    WHEN ${billingCharges.pricingSnapshot}->'customer'->>'base_currency' = ${billingCharges.supplierCurrency}
      AND (${billingCharges.pricingSnapshot}->'customer'->'fx_rate'->>'numerator') ~ '^[1-9][0-9]*$'
      AND (${billingCharges.pricingSnapshot}->'customer'->'fx_rate'->>'denominator') ~ '^[1-9][0-9]*$'
    THEN div(
      ${effectiveSupplierCost} * (${billingCharges.pricingSnapshot}->'customer'->'fx_rate'->>'numerator')::numeric
        + (${billingCharges.pricingSnapshot}->'customer'->'fx_rate'->>'denominator')::numeric - 1,
      (${billingCharges.pricingSnapshot}->'customer'->'fx_rate'->>'denominator')::numeric
    )::text
    ELSE (
      SELECT div(
        ${effectiveSupplierCost} * fx.rate_numerator + fx.rate_denominator - 1,
        fx.rate_denominator
      )::text
      FROM public.fx_rate_versions fx
      WHERE fx.base_currency = ${billingCharges.supplierCurrency}
        AND fx.quote_currency = ${billingCharges.currency}
        AND fx.cancelled_at IS NULL
        AND fx.effective_from <= ${ratedAt}
        AND (fx.effective_to IS NULL OR ${ratedAt} < fx.effective_to)
      ORDER BY fx.effective_from DESC
      LIMIT 1
    )
  END`;
}

export function createLedgerQueries(db: SQL) {
  const orm = createDrizzle(db);
  const { primaryLotId: _primaryLotId, ...chargeColumns } = getTableColumns(billingCharges);

  return {
    async getRoutingCostReport({ model, from, to }: { model: string; from: Date; to: Date }) {
      const durationMs = to.getTime() - from.getTime();
      if (!Number.isFinite(durationMs) || durationMs <= 0 || durationMs > 3_600_000) {
        throw new Error(
          "The routing cost report requires an increasing window of at most one hour",
        );
      }
      const startId = requestIdBoundary(from);
      const endId = requestIdBoundary(to);

      return db.begin(async (tx) => {
        await tx`SET TRANSACTION READ ONLY`;
        await tx`SET LOCAL statement_timeout = '5s'`;
        const [report] = await tx<
          {
            cohort_requests: number;
            currencies: {
              currency: string | null;
              supplier_cost_atoms: string;
              unknown_reserved_atoms: string;
              unknown_attempts: number;
              unknown_attempts_without_reconciliation_start: number;
              oldest_unknown_reconciliation_age_ms: number | null;
            }[];
          }[]
        >`
          WITH cohort AS MATERIALIZED (
            SELECT request_id, state, supplier_holds, reconciliation_started_at
            FROM public.billing_holds
            WHERE model = ${model} AND operation = 'chat'
              AND request_id >= ${startId}::uuid AND request_id < ${endId}::uuid
              AND substring(request_id::text, 15, 1) = '7'
          ), fast_charges AS MATERIALIZED (
            SELECT charge.request_id, charge.supplier_currency,
                   charge.supplier_cost_atoms,
                   charge.supplier_journal_id
            FROM public.billing_charges charge
            WHERE charge.model = ${model} AND charge.operation = 'chat'
              AND charge.request_id >= ${startId}::uuid AND charge.request_id < ${endId}::uuid
              AND substring(charge.request_id::text, 15, 1) = '7'
              AND NOT EXISTS (
                SELECT 1 FROM public.billing_holds h WHERE h.request_id = charge.request_id
              )
          ), charges AS MATERIALIZED (
            SELECT charge.request_id, charge.supplier_currency,
                   coalesce(${reviewedSupplierCost(tx, tx`cohort.supplier_holds`, tx`charge.selected_attempt_id::text`)},
                     charge.supplier_cost_atoms) AS supplier_cost_atoms,
                   charge.supplier_journal_id
            FROM cohort JOIN public.billing_charges charge USING (request_id)
            UNION ALL
            SELECT request_id, supplier_currency, supplier_cost_atoms, supplier_journal_id
            FROM fast_charges
          ), expenses AS (
            SELECT supplier_currency AS currency, supplier_cost_atoms AS atoms
            FROM charges WHERE supplier_currency IS NOT NULL OR supplier_cost_atoms <> 0
            UNION ALL
            SELECT entry.currency, coalesce(${reviewedSupplierCost(tx, tx`cohort.supplier_holds`, tx`split_part(entry.reference, ':', 2)`)}, entry.atoms)
            FROM cohort JOIN public.ledger_entries entry USING (request_id)
            WHERE entry.side = 'SUPPLIER' AND entry.kind = 'SUPPLIER_COST'
              AND entry.account = 'upstream:expense'
              AND starts_with(entry.reference, 'supplier_attempt_resolution:')
              AND NOT EXISTS (
                SELECT 1 FROM charges
                WHERE charges.request_id = entry.request_id AND charges.supplier_journal_id = entry.journal_id
              )
          ), cost AS (
            SELECT currency, sum(atoms) AS atoms FROM expenses GROUP BY currency
          ), unresolved AS (
            SELECT attempt->>'currency' AS currency, sum((attempt->>'held_atoms')::numeric) AS atoms,
                   count(*)::int AS attempts,
                   count(*) FILTER (WHERE reconciliation_started_at IS NULL)::int AS missing_start,
                   min(reconciliation_started_at) AS oldest_start
            FROM cohort CROSS JOIN LATERAL jsonb_array_elements(supplier_holds) attempt
            WHERE attempt->>'state' = 'UNKNOWN'
               OR (cohort.state = 'UNKNOWN' AND attempt->>'state' = 'HELD')
            GROUP BY attempt->>'currency'
          )
          SELECT ((SELECT count(*)::int FROM cohort) + (SELECT count(*)::int FROM fast_charges)) AS cohort_requests, (
            SELECT coalesce(jsonb_agg(jsonb_build_object(
              'currency', currency,
              'supplier_cost_atoms', coalesce(cost.atoms, 0)::text,
              'unknown_reserved_atoms', coalesce(unresolved.atoms, 0)::text,
              'unknown_attempts', coalesce(unresolved.attempts, 0),
              'unknown_attempts_without_reconciliation_start', coalesce(unresolved.missing_start, 0),
              'oldest_unknown_reconciliation_age_ms', CASE WHEN unresolved.oldest_start IS NOT NULL THEN
                greatest(0, floor(extract(epoch FROM (now() - unresolved.oldest_start)) * 1000))::float8
              END
            ) ORDER BY currency), '[]'::jsonb)
            FROM cost FULL JOIN unresolved USING (currency)
          ) AS currencies
        `;
        return report!;
      });
    },

    async listCharges(input: {
      billing_account_id?: string;
      api_key_id?: string;
      request_id?: string;
      includeSettlementBasis?: boolean;
      member_id?: string;
      outcome?: "SETTLED" | "RELEASED" | "DEBT" | "MODERATION_BLOCKED" | "UNKNOWN_RESOLVED";
      from?: string;
      to?: string;
      limit?: number;
      offset?: number;
      cursor?: LedgerListCursor | null;
    }) {
      const limit = Math.min(200, Math.max(1, input.limit ?? 50));
      const paginate = input.cursor !== undefined;
      const offset = paginate ? 0 : Math.max(0, input.offset ?? 0);
      const holdOwner = and(
        eq(billingHolds.requestId, billingCharges.requestId),
        eq(billingHolds.billingAccountId, billingCharges.billingAccountId),
      );
      const conds: DrizzleSQL[] = [];
      let billingAccountId = input.billing_account_id;
      if (input.api_key_id && !billingAccountId) {
        const [owner] = await db<{ billing_account_id: string }[]>`
          SELECT billing_account_id::text AS billing_account_id
          FROM public.api_keys
          WHERE id = ${input.api_key_id}::uuid
        `;
        if (!owner) {
          return paginate
            ? { items: [], next_cursor: null }
            : { items: [], total: 0, limit, offset };
        }
        billingAccountId = owner.billing_account_id;
      }
      if (billingAccountId) conds.push(eq(billingCharges.billingAccountId, billingAccountId));
      if (input.api_key_id) conds.push(eq(billingCharges.apiKeyId, input.api_key_id));
      if (input.request_id) conds.push(eq(billingCharges.requestId, input.request_id));
      if (input.member_id) conds.push(eq(billingHolds.enterpriseMemberId, input.member_id));
      if (input.outcome) conds.push(eq(billingCharges.outcome, input.outcome));
      if (input.from) conds.push(gte(billingCharges.createdAt, input.from));
      if (input.to) conds.push(lt(billingCharges.createdAt, input.to));
      if (input.cursor)
        conds.push(sql`(${billingCharges.createdAt}, ${billingCharges.id})
        < (${input.cursor.before_created_at}::timestamptz, ${input.cursor.before_id}::uuid)`);
      const where = conds.length > 0 ? and(...conds) : undefined;

      const [items, countRows] = await Promise.all([
        orm
          .select({
            ...chargeColumns,
            lotAllocations: effectiveChargeLotAllocationsSql(),
            ...(input.includeSettlementBasis
              ? { settlementBasis: chargeSettlementBasisSelect() }
              : {}),
            memberId: billingHolds.enterpriseMemberId,
            reviewedSupplierCostAtoms: sql<
              string | null
            >`${reviewedSupplierCostExpression()}::text`,
            convertedSupplierCostAtoms: convertedSupplierCostExpression(),
            ...(paginate
              ? {
                  cursor_created_at: sql<string>`to_char(${billingCharges.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
                }
              : {}),
          })
          .from(billingCharges)
          .leftJoin(billingHolds, holdOwner)
          .where(where)
          .orderBy(desc(billingCharges.createdAt), desc(billingCharges.id))
          .limit(limit + Number(paginate))
          .offset(offset),
        paginate
          ? []
          : orm
              .select({ total: sql<number>`count(*)::int` })
              .from(billingCharges)
              .leftJoin(billingHolds, holdOwner)
              .where(where),
      ]);
      if (!paginate) return { items, total: Number(countRows[0]?.total ?? 0), limit, offset };
      const next_cursor = nextLedgerCursor(items, limit);
      return {
        items: items.map(({ cursor_created_at: _cursor, ...row }) => row),
        next_cursor,
      };
    },

    async listFundingOperations(input: {
      side?: "CUSTOMER" | "SUPPLIER";
      entity_id?: string;
      billing_account_id?: string;
      account_id?: string;
      kind?: "CREDIT" | "REFUND" | "ADJUST" | "SUPPLIER_RECHARGE" | "SUPPLIER_ADJUST";
      currency?: string;
      from?: string;
      to?: string;
      limit?: number;
      offset?: number;
      cursor?: LedgerListCursor | null;
    }) {
      const limit = Math.min(200, Math.max(1, input.limit ?? 50));
      const paginate = input.cursor !== undefined;
      const offset = paginate ? 0 : Math.max(0, input.offset ?? 0);
      const side = input.side ?? null;
      const entityId = input.entity_id ?? null;
      const billingAccountId = input.billing_account_id ?? null;
      const accountId = input.account_id ?? null;
      const kind = input.kind ?? null;
      const currency = input.currency ?? null;
      const from = input.from ?? null;
      const to = input.to ?? null;

      const scope = db`
        FROM public.funding_operations f
        LEFT JOIN public.funding_operations debit
          ON f.side = 'CUSTOMER' AND f.kind = 'ADJUST' AND f.currency = ${SERVICE_POINTS}
          AND f.amount_atoms > 0 AND f.external_ref = 'restore:' || (f.payload->>'reverse_adjustment_ref')
          AND debit.side = f.side AND debit.entity_id = f.entity_id AND debit.kind = f.kind
          AND debit.currency = f.currency AND debit.external_ref = f.payload->>'reverse_adjustment_ref'
          AND lower(debit.payload->>'target_lot_id') = lower(f.payload->>'target_lot_id')
        CROSS JOIN LATERAL (
          SELECT CASE WHEN f.side = 'CUSTOMER' AND f.currency = ${SERVICE_POINTS}
            AND f.kind = 'ADJUST' AND f.payload ? 'target_lot_id'
            AND (
              coalesce(debit.payload, f.payload)->'point_refund_debit' = 'true'::jsonb
              OR (coalesce(debit.amount_atoms, f.amount_atoms) < 0
                AND coalesce(debit.external_ref, f.external_ref) ~ ${pointsRefundReferencePattern}
                AND (
                (coalesce(debit.external_ref, f.external_ref) LIKE ${POINTS_REFUND_REFERENCE_PREFIX + "%"}
                  AND coalesce(debit.payload, f.payload)->>'lot_kind' = 'CASH'
                  AND coalesce(debit.reason, f.reason) = 'Reserve points for purchase refund')
                OR (coalesce(debit.external_ref, f.external_ref) LIKE ${POINTS_BONUS_REFUND_REFERENCE_PREFIX + "%"}
                  AND coalesce(debit.payload, f.payload)->>'lot_kind' = 'GRANT'
                  AND coalesce(debit.reason, f.reason) = 'Claw back purchase bonus for refund')
              ))
            )
            THEN 'REFUND' ELSE f.kind END AS kind
        ) transaction
        LEFT JOIN public.wallets w ON f.side = 'CUSTOMER' AND w.id = f.entity_id
        LEFT JOIN public.billing_charges bc ON f.side = 'CUSTOMER' AND bc.id = f.entity_id
        WHERE (${side}::text IS NULL OR f.side = ${side}::text)
          AND (${entityId}::uuid IS NULL OR f.entity_id = ${entityId}::uuid)
          AND (${billingAccountId}::uuid IS NULL OR coalesce(
            w.billing_account_id,
            bc.billing_account_id,
            CASE WHEN f.side = 'CUSTOMER' AND (f.payload->>'billing_account_id') ~ '^[0-9a-fA-F-]{36}$'
              THEN (f.payload->>'billing_account_id')::uuid END
          ) = ${billingAccountId}::uuid)
          AND (${accountId}::uuid IS NULL OR (f.side = 'SUPPLIER' AND f.entity_id = ${accountId}::uuid))
          AND (${kind}::text IS NULL OR transaction.kind = ${kind}::text)
          AND (${currency}::text IS NULL OR f.currency = ${currency}::text)
          AND (${from}::timestamptz IS NULL OR f.created_at >= ${from}::timestamptz)
          AND (${to}::timestamptz IS NULL OR f.created_at < ${to}::timestamptz)
          ${
            input.cursor
              ? db`AND (f.created_at, f.id) < (${input.cursor.before_created_at}::timestamptz, ${input.cursor.before_id}::uuid)`
              : db``
          }
      `;
      const [rows, countRows] = await Promise.all([
        db<
          (Omit<FundingOperationRecord, "created_at"> & {
            created_at: Date | string;
            cursor_created_at?: string;
          })[]
        >`
          SELECT
            f.id::text AS id,
            f.side,
            f.entity_id::text AS entity_id,
            coalesce(
              w.billing_account_id,
              bc.billing_account_id,
              CASE WHEN f.side = 'CUSTOMER' AND (f.payload->>'billing_account_id') ~ '^[0-9a-fA-F-]{36}$'
                THEN (f.payload->>'billing_account_id')::uuid END
            )::text AS billing_account_id,
            coalesce(
              w.id,
              bc.wallet_id,
              CASE WHEN f.side = 'CUSTOMER' AND (f.payload->>'wallet_id') ~ '^[0-9a-fA-F-]{36}$'
                THEN (f.payload->>'wallet_id')::uuid END
            )::text AS wallet_id,
            coalesce(
              bc.id,
              CASE WHEN f.side = 'CUSTOMER' AND (f.payload->>'charge_id') ~ '^[0-9a-fA-F-]{36}$'
                THEN (f.payload->>'charge_id')::uuid END
            )::text AS charge_id,
            CASE WHEN f.side = 'SUPPLIER' THEN f.entity_id::text ELSE NULL END AS account_id,
            transaction.kind,
            f.external_ref,
            f.amount_atoms::text AS amount_atoms,
            f.currency,
            f.reason,
            f.payload,
            f.receipt,
            f.created_at
            ${
              paginate
                ? db`, to_char(f.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_created_at`
                : db``
            }
          ${scope}
          ORDER BY f.created_at DESC, f.id DESC
          LIMIT ${limit + Number(paginate)}
          OFFSET ${offset}
        `,
        paginate ? [] : db<{ total: number }[]>`SELECT count(*)::int AS total ${scope}`,
      ]);

      const next_cursor = paginate ? nextLedgerCursor(rows, limit) : null;
      const items: FundingOperationRecord[] = rows.map((r) => ({
        id: r.id,
        side: r.side,
        entity_id: r.entity_id,
        billing_account_id: r.billing_account_id,
        wallet_id: r.wallet_id,
        charge_id: r.charge_id,
        account_id: r.account_id,
        kind: r.kind,
        external_ref: r.external_ref,
        amount_atoms: r.amount_atoms,
        currency: r.currency,
        reason: r.reason,
        payload: r.payload ?? {},
        receipt: r.receipt ?? {},
        created_at:
          r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
      }));
      return paginate
        ? { items, next_cursor }
        : { items, total: Number(countRows[0]?.total ?? 0), limit, offset };
    },

    getFinanceSummary(input: FinanceSummaryFilter) {
      return getFinanceSummary(db, input);
    },

    getSupplierPeriodStatement(input: SupplierPeriodStatementFilter) {
      return getSupplierPeriodStatement(db, input);
    },

    getCustomerPeriodStatement(input: CustomerPeriodStatementFilter) {
      return getCustomerPeriodStatement(db, input);
    },

    async listLedgerEntries(input: {
      journal_id?: string;
      side?: "CUSTOMER" | "SUPPLIER";
      entity_id?: string;
      request_id?: string;
      kind?: string;
      from?: string;
      to?: string;
      limit?: number;
      offset?: number;
      cursor?: LedgerEntryListCursor | null;
    }) {
      const limit = Math.min(200, Math.max(1, input.limit ?? 50));
      const paginate = input.cursor !== undefined;
      const offset = paginate ? 0 : Math.max(0, input.offset ?? 0);
      const conds: DrizzleSQL[] = [];
      if (input.journal_id) conds.push(eq(ledgerEntries.journalId, input.journal_id));
      if (input.side) conds.push(eq(ledgerEntries.side, input.side));
      if (input.entity_id) conds.push(eq(ledgerEntries.entityId, input.entity_id));
      if (input.request_id) {
        const chRows = await orm
          .select({
            customerJournalId: billingCharges.customerJournalId,
            supplierJournalId: billingCharges.supplierJournalId,
          })
          .from(billingCharges)
          .where(eq(billingCharges.requestId, input.request_id));
        const jids: string[] = [];
        const ch = chRows[0];
        if (ch?.customerJournalId) jids.push(ch.customerJournalId);
        if (ch?.supplierJournalId) jids.push(ch.supplierJournalId);
        if (jids.length > 0) {
          conds.push(
            or(
              eq(ledgerEntries.requestId, input.request_id),
              inArray(ledgerEntries.journalId, jids),
            )!,
          );
        } else {
          conds.push(eq(ledgerEntries.requestId, input.request_id));
        }
      }
      if (input.kind) conds.push(eq(ledgerEntries.kind, input.kind));
      if (input.from) conds.push(gte(ledgerEntries.createdAt, input.from));
      if (input.to) conds.push(lt(ledgerEntries.createdAt, input.to));
      if (input.cursor) {
        conds.push(
          sql`(
            ${ledgerEntries.createdAt} < ${input.cursor.before_created_at}::timestamptz
            OR (
              ${ledgerEntries.createdAt} = ${input.cursor.before_created_at}::timestamptz
              AND (${ledgerEntries.journalId}, ${ledgerEntries.ordinal}) > (${input.cursor.before_journal_id}::uuid, ${input.cursor.before_ordinal}::smallint)
            )
          )`,
        );
      }
      const where = conds.length > 0 ? and(...conds) : undefined;

      const [items, countRows] = await Promise.all([
        orm
          .select({
            ...getTableColumns(ledgerEntries),
            ...(paginate
              ? {
                  cursor_created_at: sql<string>`to_char(${ledgerEntries.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
                }
              : {}),
          })
          .from(ledgerEntries)
          .where(where)
          .orderBy(
            desc(ledgerEntries.createdAt),
            asc(ledgerEntries.journalId),
            asc(ledgerEntries.ordinal),
          )
          .limit(limit + Number(paginate))
          .offset(offset),
        paginate
          ? []
          : orm
              .select({ total: sql<number>`count(*)::int` })
              .from(ledgerEntries)
              .where(where),
      ]);
      if (!paginate) return { items, total: Number(countRows[0]?.total ?? 0), limit, offset };
      let next_cursor: LedgerEntryListCursor | null = null;
      if (items.length > limit) {
        items.pop();
        const tail = items.at(-1);
        if (!tail?.cursor_created_at) throw new Error("Ledger entry cursor timestamp is missing");
        next_cursor = {
          before_created_at: tail.cursor_created_at,
          before_journal_id: tail.journalId,
          before_ordinal: tail.ordinal,
        };
      }
      return {
        items: items.map(({ cursor_created_at: _cursor, ...row }) => row),
        next_cursor,
      };
    },

    async listHolds(input: {
      state?: "HELD" | "SETTLED" | "RELEASED" | "UNKNOWN" | "CONFLICT";
      billing_account_id?: string;
      limit?: number;
      offset?: number;
    }) {
      const limit = Math.min(200, Math.max(1, input.limit ?? 50));
      const offset = Math.max(0, input.offset ?? 0);
      const conds: DrizzleSQL[] = [];
      if (input.state) conds.push(eq(billingHolds.state, input.state));
      if (input.billing_account_id)
        conds.push(eq(billingHolds.billingAccountId, input.billing_account_id));
      const where = conds.length > 0 ? and(...conds) : undefined;

      const [items, countRows] = await Promise.all([
        orm
          .select({ ...getTableColumns(billingHolds), currency: wallets.currency })
          .from(billingHolds)
          .innerJoin(wallets, eq(wallets.id, billingHolds.walletId))
          .where(where)
          .orderBy(desc(billingHolds.createdAt))
          .limit(limit)
          .offset(offset),
        orm
          .select({ total: sql<number>`count(*)::int` })
          .from(billingHolds)
          .where(where),
      ]);
      return { items, total: Number(countRows[0]?.total ?? 0), limit, offset };
    },

    async getRequestBilling(requestId: string, includeSettlementBasis = false) {
      return orm.transaction(
        async (tx) => {
          const [holds, charges] = await Promise.all([
            tx
              .select({ ...getTableColumns(billingHolds), currency: wallets.currency })
              .from(billingHolds)
              .innerJoin(wallets, eq(wallets.id, billingHolds.walletId))
              .where(eq(billingHolds.requestId, requestId)),
            tx
              .select({
                ...chargeColumns,
                lotAllocations: effectiveChargeLotAllocationsSql(),
                ...(includeSettlementBasis
                  ? { settlementBasis: chargeSettlementBasisSelect() }
                  : {}),
                reviewedSupplierCostAtoms: sql<
                  string | null
                >`${reviewedSupplierCostExpression()}::text`,
                convertedSupplierCostAtoms: convertedSupplierCostExpression(),
              })
              .from(billingCharges)
              .leftJoin(billingHolds, eq(billingHolds.requestId, billingCharges.requestId))
              .where(eq(billingCharges.requestId, requestId)),
          ]);
          const ch = charges[0] ?? null;
          const jids: string[] = [];
          if (ch?.customerJournalId) jids.push(ch.customerJournalId);
          if (ch?.supplierJournalId) jids.push(ch.supplierJournalId);
          const entryWhere =
            jids.length > 0
              ? or(eq(ledgerEntries.requestId, requestId), inArray(ledgerEntries.journalId, jids))
              : eq(ledgerEntries.requestId, requestId);
          const entries = await tx
            .select()
            .from(ledgerEntries)
            .where(entryWhere)
            .orderBy(
              asc(ledgerEntries.createdAt),
              asc(ledgerEntries.journalId),
              asc(ledgerEntries.ordinal),
            );
          return {
            hold: holds[0] ?? null,
            charge: ch,
            entries,
          };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },
  };
}
