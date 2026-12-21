import { reviewedSupplierCost } from "./supplier-overrun.ts";
import type { SQL } from "bun";
import type {
  FinanceSummaryCurrencyRow,
  FinanceSummaryDimensionRow,
  FinanceSummaryReport,
} from "./types.ts";

export type FinanceSummaryFilter = {
  from?: string;
  to?: string;
  billing_account_id?: string;
  currency?: string;
};

type DimensionRow = {
  key: string;
  currency: string;
  charge_count: number;
  customer_billed_atoms: string;
  customer_refunded_atoms: string;
  supplier_cost_atoms: string | null;
  unconverted_supplier_currencies: string[];
};

export function getFinanceSummary(
  source: SQL,
  input: FinanceSummaryFilter,
): Promise<FinanceSummaryReport> {
  return source.begin("isolation level repeatable read read only", async (db) => {
    const from = input.from ?? null;
    const to = input.to ?? null;
    const billingAccountId = input.billing_account_id ?? null;
    const currency = input.currency ?? null;

    const supplierCost = db`
      CASE WHEN count(cost.converted) = count(*) THEN coalesce(sum(cost.converted), 0) END
    `;
    const unconvertedCurrencies = db`
      coalesce(array_agg(DISTINCT supplier_currency ORDER BY supplier_currency)
        FILTER (WHERE cost.converted IS NULL), '{}'::text[])
    `;
    const filters = (
      account: SQL.Query<unknown>,
      curr: SQL.Query<unknown>,
      at: SQL.Query<unknown>,
    ) => db`
      (${billingAccountId}::uuid IS NULL OR ${account} = ${billingAccountId}::uuid)
      AND (${currency}::text IS NULL OR ${curr} = ${currency}::text)
      AND (${from}::timestamptz IS NULL OR ${at} >= ${from}::timestamptz)
      AND (${to}::timestamptz IS NULL OR ${at} < ${to}::timestamptz)
    `;
    const charges = db`
      FROM (
        SELECT c.billing_account_id, c.model, c.channel_id, coalesce(h.created_at, c.created_at) AS rated_at, c.currency, c.pricing_snapshot,
          c.outcome, c.customer_atoms, c.funded_atoms, c.debt_atoms, c.refunded_atoms,
          c.supplier_currency,
          coalesce(${reviewedSupplierCost(db, db`h.supplier_holds`, db`c.selected_attempt_id::text`)}, c.supplier_cost_atoms) AS supplier_cost_atoms,
          1 AS charge_count
        FROM public.billing_charges c
        LEFT JOIN public.billing_holds h ON h.request_id = c.request_id
        WHERE ${filters(db`c.billing_account_id`, db`c.currency`, db`c.created_at`)}
        UNION ALL
        SELECT h.billing_account_id, h.model,
          (attempt->>'channel_id')::uuid, h.created_at, w.currency,
          jsonb_build_object('customer', attempt->'customer_pricing_snapshot',
            'supplier', attempt->'supplier_pricing_snapshot'),
          NULL, 0, 0, 0, 0, entry.currency,
          coalesce((attempt->'overrun'->>'confirmed_cost_atoms')::numeric, entry.atoms), 0
        FROM public.billing_holds h
        JOIN public.wallets w ON w.id = h.wallet_id
        LEFT JOIN public.billing_charges c ON c.request_id = h.request_id
        CROSS JOIN LATERAL jsonb_array_elements(h.supplier_holds) attempt
        JOIN public.ledger_entries entry ON entry.request_id = h.request_id
          AND entry.side = 'SUPPLIER' AND entry.kind = 'SUPPLIER_COST'
          AND entry.account = 'upstream:expense'
          AND entry.reference = 'supplier_attempt_resolution:' || (attempt->>'attempt_id')
          AND entry.journal_id IS DISTINCT FROM c.supplier_journal_id
        WHERE attempt->'resolution'->>'action' = 'SETTLE'
          AND ${filters(db`h.billing_account_id`, db`w.currency`, db`coalesce(c.created_at, h.created_at)`)}
      ) billing
      LEFT JOIN LATERAL (
        SELECT fx.rate_numerator, fx.rate_denominator
        FROM (
          SELECT coalesce(
            (billing.pricing_snapshot->'supplier'->>'rated_at')::timestamptz,
            (billing.pricing_snapshot->'customer'->>'rated_at')::timestamptz,
            billing.rated_at
          ) AS at
        ) rated
        JOIN public.fx_rate_versions fx
          ON fx.base_currency = billing.supplier_currency
          AND fx.quote_currency = billing.currency
          AND fx.cancelled_at IS NULL
          AND fx.effective_from <= rated.at
          AND (fx.effective_to IS NULL OR rated.at < fx.effective_to)
        WHERE billing.supplier_currency <> billing.currency
        ORDER BY fx.effective_from DESC
        LIMIT 1
      ) supplier_fx ON true
      CROSS JOIN LATERAL (
        SELECT CASE
          WHEN supplier_cost_atoms = 0 OR supplier_currency IS NULL OR supplier_currency = currency
          THEN supplier_cost_atoms
          WHEN pricing_snapshot->'customer'->>'base_currency' = supplier_currency
            AND (pricing_snapshot->'customer'->'fx_rate'->>'numerator') ~ '^[1-9][0-9]*$'
            AND (pricing_snapshot->'customer'->'fx_rate'->>'denominator') ~ '^[1-9][0-9]*$'
          THEN div(
            supplier_cost_atoms * (pricing_snapshot->'customer'->'fx_rate'->>'numerator')::numeric
              + (pricing_snapshot->'customer'->'fx_rate'->>'denominator')::numeric - 1,
            (pricing_snapshot->'customer'->'fx_rate'->>'denominator')::numeric
          )
          WHEN supplier_fx.rate_numerator IS NOT NULL THEN div(
            supplier_cost_atoms * supplier_fx.rate_numerator + supplier_fx.rate_denominator - 1,
            supplier_fx.rate_denominator
          )
        END AS converted
      ) cost
    `;
    const dimension = (
      key: SQL.Query<unknown>,
      group: SQL.Query<unknown>,
      order: SQL.Query<unknown>,
    ) =>
      db<DimensionRow[]>`
        WITH grouped AS (
          SELECT
            ${key} AS key,
            currency,
            sum(charge_count)::int AS charge_count,
            coalesce(sum(customer_atoms), 0) AS customer_billed_atoms,
            coalesce(sum(refunded_atoms), 0) AS customer_refunded_atoms,
            ${supplierCost} AS supplier_cost_atoms,
            ${unconvertedCurrencies} AS unconverted_supplier_currencies
          ${charges}
          GROUP BY ${group}, currency
        ),
        ranked AS (
          SELECT
            *,
            row_number() OVER (PARTITION BY currency ORDER BY ${order}) AS currency_rank
          FROM grouped
        )
        SELECT
          key,
          currency,
          charge_count,
          customer_billed_atoms::text AS customer_billed_atoms,
          customer_refunded_atoms::text AS customer_refunded_atoms,
          supplier_cost_atoms::text AS supplier_cost_atoms,
          unconverted_supplier_currencies
        FROM ranked
        WHERE currency_rank <= 50
        ORDER BY ${order}, currency ASC
      `;

    const [chargeByCurr, fundingByCurr, modelRows, billingAccountRows, channelRows] =
      await Promise.all([
        db<
          {
            currency: string;
            charge_count: number;
            moderation_absorbed_count: number;
            customer_billed_atoms: string;
            customer_funded_atoms: string;
            customer_debt_atoms: string;
            customer_refunded_atoms: string;
            supplier_cost_atoms: string | null;
            unconverted_supplier_currencies: string[];
          }[]
        >`
          SELECT
            currency,
            sum(charge_count)::int AS charge_count,
            count(*) FILTER (WHERE outcome = 'MODERATION_BLOCKED' AND customer_atoms = 0)::int AS moderation_absorbed_count,
            coalesce(sum(customer_atoms), 0)::text AS customer_billed_atoms,
            coalesce(sum(funded_atoms), 0)::text AS customer_funded_atoms,
            coalesce(sum(debt_atoms), 0)::text AS customer_debt_atoms,
            coalesce(sum(refunded_atoms), 0)::text AS customer_refunded_atoms,
            ${supplierCost}::text AS supplier_cost_atoms,
          ${unconvertedCurrencies} AS unconverted_supplier_currencies
          ${charges}
          GROUP BY currency
          ORDER BY currency ASC
        `,
        db<
          {
            currency: string;
            cash_topup_atoms: string;
            grant_issued_atoms: string;
            customer_adjustment_net_atoms: string;
            supplier_recharge_atoms: string;
            supplier_adjustment_net_atoms: string;
          }[]
        >`
        SELECT
          f.currency,
          coalesce(sum(f.amount_atoms) FILTER (
            WHERE f.side = 'CUSTOMER' AND f.kind = 'CREDIT'
              AND coalesce(f.payload->>'kind', f.receipt->>'kind', wl.kind, 'CASH') = 'CASH'
          ), 0)::text AS cash_topup_atoms,
          coalesce(sum(f.amount_atoms) FILTER (
            WHERE f.side = 'CUSTOMER' AND f.kind = 'CREDIT'
              AND coalesce(f.payload->>'kind', f.receipt->>'kind', wl.kind, 'CASH') = 'GRANT'
          ), 0)::text AS grant_issued_atoms,
          coalesce(sum(f.amount_atoms) FILTER (
            WHERE f.side = 'CUSTOMER' AND f.kind = 'ADJUST'
          ), 0)::text AS customer_adjustment_net_atoms,
          coalesce(sum(f.amount_atoms) FILTER (
            WHERE f.side = 'SUPPLIER' AND f.kind = 'SUPPLIER_RECHARGE'
          ), 0)::text AS supplier_recharge_atoms,
          coalesce(sum(f.amount_atoms) FILTER (
            WHERE f.side = 'SUPPLIER' AND f.kind = 'SUPPLIER_ADJUST'
          ), 0)::text AS supplier_adjustment_net_atoms
        FROM public.funding_operations f
        LEFT JOIN public.wallets w ON f.side = 'CUSTOMER' AND w.id = f.entity_id
        LEFT JOIN public.billing_charges bc ON f.side = 'CUSTOMER' AND bc.id = f.entity_id
        LEFT JOIN public.wallet_lots wl
          ON f.side = 'CUSTOMER' AND f.kind = 'CREDIT'
          AND wl.id = CASE
            WHEN (f.receipt->>'lot_id') ~ '^[0-9a-fA-F-]{36}$'
            THEN (f.receipt->>'lot_id')::uuid
            ELSE NULL
          END
        WHERE (${billingAccountId}::uuid IS NULL OR (f.side = 'CUSTOMER' AND coalesce(
          w.billing_account_id,
          bc.billing_account_id,
          CASE WHEN (f.payload->>'billing_account_id') ~ '^[0-9a-fA-F-]{36}$'
            THEN (f.payload->>'billing_account_id')::uuid END
        ) = ${billingAccountId}::uuid))
          AND (${currency}::text IS NULL OR f.currency = ${currency}::text)
          AND (${from}::timestamptz IS NULL OR f.created_at >= ${from}::timestamptz)
          AND (${to}::timestamptz IS NULL OR f.created_at < ${to}::timestamptz)
        GROUP BY f.currency
        ORDER BY f.currency ASC
      `,
        dimension(db`model`, db`model`, db`customer_billed_atoms DESC, key ASC`),
        dimension(
          db`billing_account_id::text`,
          db`billing_account_id`,
          db`customer_billed_atoms DESC, key ASC`,
        ),
        dimension(
          db`coalesce(channel_id::text, 'unknown')`,
          db`channel_id`,
          db`supplier_cost_atoms DESC NULLS LAST, key ASC`,
        ),
      ]);

    const currencies = new Set<string>([
      ...chargeByCurr.map((r) => r.currency),
      ...fundingByCurr.map((r) => r.currency),
    ]);
    const chargeMap = new Map(chargeByCurr.map((r) => [r.currency, r]));
    const fundingMap = new Map(fundingByCurr.map((r) => [r.currency, r]));

    const by_currency: FinanceSummaryCurrencyRow[] = [...currencies].sort().map((curr) => {
      const ch = chargeMap.get(curr);
      const fn = fundingMap.get(curr);
      const billed = BigInt(ch?.customer_billed_atoms ?? "0");
      const refunded = BigInt(ch?.customer_refunded_atoms ?? "0");
      const supCost = ch ? ch.supplier_cost_atoms : "0";
      const netRev = billed - refunded;
      return {
        currency: curr,
        charge_count: Number(ch?.charge_count ?? 0),
        moderation_absorbed_count: Number(ch?.moderation_absorbed_count ?? 0),
        customer_billed_atoms: billed.toString(),
        customer_funded_atoms: ch?.customer_funded_atoms ?? "0",
        customer_debt_atoms: ch?.customer_debt_atoms ?? "0",
        customer_refunded_atoms: refunded.toString(),
        net_customer_revenue_atoms: netRev.toString(),
        supplier_cost_atoms: supCost,
        gross_margin_atoms: supCost === null ? null : (netRev - BigInt(supCost)).toString(),
        unconverted_supplier_currencies: ch?.unconverted_supplier_currencies ?? [],
        cash_topup_atoms: fn?.cash_topup_atoms ?? "0",
        grant_issued_atoms: fn?.grant_issued_atoms ?? "0",
        customer_adjustment_net_atoms: fn?.customer_adjustment_net_atoms ?? "0",
        supplier_recharge_atoms: fn?.supplier_recharge_atoms ?? "0",
        supplier_adjustment_net_atoms: fn?.supplier_adjustment_net_atoms ?? "0",
      };
    });

    const toDimRow = (r: DimensionRow): FinanceSummaryDimensionRow => {
      const billed = BigInt(r.customer_billed_atoms);
      const refunded = BigInt(r.customer_refunded_atoms);
      const sup = r.supplier_cost_atoms;
      const netRev = billed - refunded;
      return {
        key: r.key,
        currency: r.currency,
        charge_count: Number(r.charge_count),
        customer_billed_atoms: billed.toString(),
        customer_refunded_atoms: refunded.toString(),
        net_customer_revenue_atoms: netRev.toString(),
        supplier_cost_atoms: sup,
        gross_margin_atoms: sup === null ? null : (netRev - BigInt(sup)).toString(),
        unconverted_supplier_currencies: r.unconverted_supplier_currencies,
      };
    };

    return {
      from,
      to,
      billing_account_id: billingAccountId,
      currency,
      by_currency,
      by_model: modelRows.map(toDimRow),
      by_billing_account: billingAccountRows.map(toDimRow),
      by_channel: channelRows.map(toDimRow),
    };
  });
}
