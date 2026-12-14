import { Hono, type Context } from "hono";
import { inArray } from "drizzle-orm";
import { assertKnownQueryParameters, GatewayError } from "@gateway/contracts";
import { channels, upstreamAccounts } from "../db/schema.ts";
import { resolveEnterpriseMemberDirectory } from "../enterprise-member-lookup.ts";
import { streamCsv, type CsvPage } from "./csv.ts";
import {
  enrichAdminChargeDecimals,
  parseUuid,
  safeFormatAtoms,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

type Row = Record<string, unknown>;
type IdCursor = { before_created_at: string; before_id: string };
type EntryCursor = {
  before_created_at: string;
  before_journal_id: string;
  before_ordinal: number;
};

const exportPageSize = 200;

const chargeColumns = [
  "created_at",
  "id",
  "request_id",
  "org_name",
  "billing_account_name",
  "billing_account_id",
  "channel_name",
  "channel_id",
  "model",
  "operation",
  "outcome",
  "currency",
  "customer_decimal",
  "funded_decimal",
  "debt_decimal",
  "refunded_decimal",
  "net_revenue_decimal",
  "supplier_currency",
  "supplier_cost_decimal",
  "conversion_currency",
  "converted_supplier_cost_decimal",
  "gross_margin_decimal",
].join(",");

const transactionColumns = [
  "created_at",
  "id",
  "side",
  "kind",
  "org_name",
  "account_name",
  "account_id",
  "currency",
  "amount_decimal",
  "external_ref",
  "reason",
].join(",");

const ledgerEntryColumns = [
  "created_at",
  "journal_id",
  "ordinal",
  "side",
  "entity_id",
  "request_id",
  "kind",
  "account",
  "currency",
  "amount_decimal",
  "reference",
].join(",");

const supplierStatementColumns = [
  "account_name",
  "account_id",
  "account_state",
  "currency",
  "opening_balance_decimal",
  "period_recharge_decimal",
  "period_cost_decimal",
  "period_adjustment_net_decimal",
  "closing_balance_decimal",
  "reconciled",
  "live_balance_decimal",
  "live_reserved_decimal",
  "unknown_reserved_decimal",
  "unknown_attempt_count",
  "pending_overrun_count",
  "pending_overrun_excess_decimal",
].join(",");

const customerStatementColumns = [
  "org_name",
  "billing_account_name",
  "billing_account_id",
  "currency",
  "opening_balance_decimal",
  "opening_debt_decimal",
  "opening_net_decimal",
  "period_credit_decimal",
  "period_cash_topup_decimal",
  "period_grant_decimal",
  "period_consumed_decimal",
  "period_refunded_decimal",
  "period_expired_decimal",
  "period_transfer_net_decimal",
  "period_adjustment_net_decimal",
  "closing_balance_decimal",
  "closing_debt_decimal",
  "closing_net_decimal",
  "reconciled",
  "live_available_decimal",
  "live_reserved_decimal",
  "live_debt_decimal",
].join(",");

const enterpriseOverrunColumns = [
  "created_at",
  "request_id",
  "org_name",
  "billing_account_name",
  "billing_account_id",
  "member_display_name",
  "member_email",
  "member_id",
  "currency",
  "authorized_decimal",
  "actual_decimal",
  "overrun_decimal",
].join(",");

const exportTypes = new Set([
  "charges",
  "transactions",
  "ledger_entries",
  "supplier_statement",
  "customer_statement",
  "enterprise_overruns",
]);

function effectiveCutoff(rawTo: string | undefined): string {
  const cutoff = new Date().toISOString();
  if (rawTo && (Number.isNaN(Date.parse(rawTo)) || Date.parse(rawTo) < Date.parse(cutoff))) {
    return rawTo;
  }
  return cutoff;
}

export function registerAdminFinanceExportRoutes({
  app,
  deps,
  mapBillingAccounts,
  gatewayBillingAccountFilter,
}: {
  app: Hono<ConsoleEnv>;
  deps: ConsoleDeps;
  mapBillingAccounts: (items: Record<string, unknown>[]) => Promise<Record<string, unknown>[]>;
  gatewayBillingAccountFilter: (
    c: Context,
    ...otherFilters: string[]
  ) => Promise<string | undefined>;
}) {
  async function loadChannelNames(ids: unknown[]): Promise<Map<string, string>> {
    const unique = Array.from(new Set(ids.filter((id): id is string => typeof id === "string")));
    if (unique.length === 0) return new Map();
    const rows = await deps.orm
      .select({ id: channels.id, name: channels.name })
      .from(channels)
      .where(inArray(channels.id, unique));
    return new Map(rows.map((row) => [row.id, row.name]));
  }

  async function loadUpstreamAccountNames(ids: unknown[]): Promise<Map<string, string>> {
    const unique = Array.from(new Set(ids.filter((id): id is string => typeof id === "string")));
    if (unique.length === 0) return new Map();
    const rows = await deps.orm
      .select({ id: upstreamAccounts.id, name: upstreamAccounts.name })
      .from(upstreamAccounts)
      .where(inArray(upstreamAccounts.id, unique));
    return new Map(rows.map((row) => [row.id, row.name]));
  }

  app.get("/finance/export", async (c) => {
    const type = c.req.query("type") ?? "";
    if (!exportTypes.has(type)) {
      throw new GatewayError(400, "validation_error", "Unsupported finance export type");
    }
    const signal = c.req.raw.signal;
    const dateStamp = new Date().toISOString().slice(0, 10);

    if (type === "charges") {
      const billingAccountId = await gatewayBillingAccountFilter(
        c,
        "type",
        "api_key_id",
        "request_id",
        "outcome",
        "from",
        "to",
      );
      const to = effectiveCutoff(c.req.query("to"));
      const fetchPage = async (cursor: IdCursor | null): Promise<CsvPage<Row, IdCursor>> => {
        const page = (await deps.gateway.listCharges({
          billing_account_id: billingAccountId,
          api_key_id: c.req.query("api_key_id"),
          request_id: c.req.query("request_id"),
          outcome: c.req.query("outcome"),
          from: c.req.query("from"),
          to,
          limit: String(exportPageSize),
          pagination: "keyset",
          ...cursor,
        })) as CsvPage<Row, IdCursor>;
        const mapped = (await mapBillingAccounts(page.items)).map(enrichAdminChargeDecimals);
        const channelNames = await loadChannelNames(mapped.map((row) => row.channel_id));
        return {
          items: mapped.map((row) => ({
            ...row,
            channel_name:
              typeof row.channel_id === "string" ? (channelNames.get(row.channel_id) ?? "") : "",
          })),
          next_cursor: page.next_cursor,
        };
      };
      const body = await streamCsv(
        chargeColumns,
        (row) => {
          const margin = row.converted_gross_margin_decimal ?? row.gross_margin_decimal ?? "";
          return [
            row.created_at,
            row.id,
            row.request_id,
            row.org_name ?? "",
            row.billing_account_name ?? "",
            row.billing_account_id,
            row.channel_name ?? "",
            row.channel_id ?? "",
            row.model,
            row.operation,
            row.outcome,
            row.currency,
            row.customer_decimal ?? safeFormatAtoms(row.customer_atoms),
            row.funded_decimal ?? safeFormatAtoms(row.funded_atoms),
            row.debt_decimal ?? safeFormatAtoms(row.debt_atoms),
            row.refunded_decimal ?? safeFormatAtoms(row.refunded_atoms),
            row.net_revenue_decimal ?? safeFormatAtoms(row.net_revenue_atoms),
            row.supplier_currency ?? "",
            row.supplier_cost_decimal ?? safeFormatAtoms(row.supplier_cost_atoms),
            row.conversion_currency ?? "",
            row.converted_supplier_cost_decimal ?? "",
            margin,
          ];
        },
        fetchPage,
        signal,
      );
      return new Response(body, {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="charges-${dateStamp}.csv"`,
        },
      });
    }

    if (type === "transactions") {
      const billingAccountId = await gatewayBillingAccountFilter(
        c,
        "type",
        "side",
        "entity_id",
        "account_id",
        "kind",
        "currency",
        "from",
        "to",
      );
      const to = effectiveCutoff(c.req.query("to"));
      const fetchPage = async (cursor: IdCursor | null): Promise<CsvPage<Row, IdCursor>> => {
        const page = (await deps.gateway.listFundingOperations({
          side: c.req.query("side"),
          entity_id: c.req.query("entity_id"),
          billing_account_id: billingAccountId,
          account_id: c.req.query("account_id"),
          kind: c.req.query("kind"),
          currency: c.req.query("currency"),
          from: c.req.query("from"),
          to,
          limit: String(exportPageSize),
          pagination: "keyset",
          ...cursor,
        })) as CsvPage<Row, IdCursor>;
        const mapped = await mapBillingAccounts(page.items);
        const upstreamNames = await loadUpstreamAccountNames(mapped.map((row) => row.account_id));
        return {
          items: mapped.map((row) => ({
            ...row,
            upstream_account_name:
              typeof row.account_id === "string" ? (upstreamNames.get(row.account_id) ?? "") : "",
          })),
          next_cursor: page.next_cursor,
        };
      };
      const body = await streamCsv(
        transactionColumns,
        (row) => [
          row.created_at,
          row.id,
          row.side,
          row.kind,
          row.side === "CUSTOMER" ? (row.org_name ?? "") : "",
          row.side === "CUSTOMER"
            ? (row.billing_account_name ?? "")
            : (row.upstream_account_name ?? ""),
          row.side === "CUSTOMER" ? (row.billing_account_id ?? "") : (row.account_id ?? ""),
          row.currency,
          safeFormatAtoms(row.amount_atoms),
          row.external_ref,
          row.reason ?? "",
        ],
        fetchPage,
        signal,
      );
      return new Response(body, {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="transactions-${dateStamp}.csv"`,
        },
      });
    }

    if (type === "ledger_entries") {
      assertKnownQueryParameters(c.req.query(), [
        "type",
        "side",
        "entity_id",
        "journal_id",
        "request_id",
        "kind",
        "from",
        "to",
      ]);
      const to = effectiveCutoff(c.req.query("to"));
      const fetchPage = async (cursor: EntryCursor | null): Promise<CsvPage<Row, EntryCursor>> => {
        const page = (await deps.gateway.listLedgerEntries({
          journal_id: c.req.query("journal_id"),
          side: c.req.query("side"),
          entity_id: c.req.query("entity_id"),
          request_id: c.req.query("request_id"),
          kind: c.req.query("kind"),
          from: c.req.query("from"),
          to,
          limit: String(exportPageSize),
          pagination: "keyset",
          ...(cursor
            ? {
                before_created_at: cursor.before_created_at,
                before_journal_id: cursor.before_journal_id,
                before_ordinal: String(cursor.before_ordinal),
              }
            : {}),
        })) as CsvPage<Row, EntryCursor>;
        return page;
      };
      const body = await streamCsv(
        ledgerEntryColumns,
        (row) => [
          row.createdAt ?? row.created_at,
          row.journalId ?? row.journal_id,
          row.ordinal,
          row.side,
          row.entityId ?? row.entity_id,
          row.requestId ?? row.request_id ?? "",
          row.kind,
          row.account,
          row.currency,
          safeFormatAtoms(row.atoms),
          row.reference,
        ],
        fetchPage,
        signal,
      );
      return new Response(body, {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="ledger-entries-${dateStamp}.csv"`,
        },
      });
    }

    if (type === "supplier_statement") {
      assertKnownQueryParameters(c.req.query(), ["type", "account_id", "currency", "from", "to"]);
      const accountId = c.req.query("account_id");
      const raw = (await deps.gateway.ext.getSupplierPeriodStatement({
        ...(accountId ? { account_id: parseUuid(accountId, "account_id") } : {}),
        currency: c.req.query("currency"),
        from: c.req.query("from"),
        to: c.req.query("to"),
      })) as { items?: Row[] };
      const items = raw.items ?? [];
      const names = await loadUpstreamAccountNames(items.map((row) => row.account_id));
      const enriched: Row[] = items.map((row) => ({
        ...row,
        account_name:
          row.account_name ??
          (typeof row.account_id === "string" ? (names.get(row.account_id) ?? "") : ""),
      }));
      const body = await streamCsv(
        supplierStatementColumns,
        (row) => [
          row.account_name ?? "",
          row.account_id,
          row.account_state ?? "",
          row.currency,
          safeFormatAtoms(row.opening_balance_atoms),
          safeFormatAtoms(row.period_recharge_atoms),
          safeFormatAtoms(row.period_cost_atoms),
          safeFormatAtoms(row.period_adjustment_net_atoms),
          safeFormatAtoms(row.closing_balance_atoms),
          row.reconciled ? "TRUE" : "FALSE",
          safeFormatAtoms(row.live_balance_atoms),
          safeFormatAtoms(row.live_reserved_atoms),
          safeFormatAtoms(row.unknown_reserved_atoms),
          row.unknown_attempt_count ?? 0,
          row.pending_overrun_count ?? 0,
          safeFormatAtoms(row.pending_overrun_excess_atoms),
        ],
        async () => ({ items: enriched, next_cursor: null }),
        signal,
      );
      return new Response(body, {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="supplier-statement-${dateStamp}.csv"`,
        },
      });
    }

    if (type === "customer_statement") {
      const billingAccountId = await gatewayBillingAccountFilter(
        c,
        "type",
        "currency",
        "from",
        "to",
      );
      const currency = c.req.query("currency");
      const from = c.req.query("from");
      const to = effectiveCutoff(c.req.query("to"));
      const fetchPage = async (offset: number | null): Promise<CsvPage<Row, number>> => {
        const currentOffset = offset ?? 0;
        const raw = (await deps.gateway.ext.getCustomerPeriodStatement({
          billing_account_id: billingAccountId,
          currency,
          from,
          to,
          order: "account",
          limit: String(exportPageSize),
          offset: String(currentOffset),
        })) as { items?: Row[]; total?: number };
        const mapped = await mapBillingAccounts(raw.items ?? []);
        const nextOffset = currentOffset + mapped.length;
        const total = raw.total ?? 0;
        return {
          items: mapped,
          next_cursor: mapped.length > 0 && nextOffset < total ? nextOffset : null,
        };
      };
      const body = await streamCsv(
        customerStatementColumns,
        (row) => [
          row.org_name ?? "",
          row.billing_account_name ?? "",
          row.billing_account_id,
          row.currency,
          safeFormatAtoms(row.opening_balance_atoms),
          safeFormatAtoms(row.opening_debt_atoms),
          safeFormatAtoms(row.opening_net_atoms),
          safeFormatAtoms(row.period_credit_atoms),
          safeFormatAtoms(row.period_cash_topup_atoms),
          safeFormatAtoms(row.period_grant_atoms),
          safeFormatAtoms(row.period_consumed_atoms),
          safeFormatAtoms(row.period_refunded_atoms),
          safeFormatAtoms(row.period_expired_atoms),
          safeFormatAtoms(row.period_transfer_net_atoms),
          safeFormatAtoms(row.period_adjustment_net_atoms),
          safeFormatAtoms(row.closing_balance_atoms),
          safeFormatAtoms(row.closing_debt_atoms),
          safeFormatAtoms(row.closing_net_atoms),
          row.reconciled ? "TRUE" : "FALSE",
          safeFormatAtoms(row.live_available_atoms),
          safeFormatAtoms(row.live_reserved_atoms),
          safeFormatAtoms(row.live_debt_atoms),
        ],
        fetchPage,
        signal,
      );
      return new Response(body, {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="customer-statement-${dateStamp}.csv"`,
        },
      });
    }

    const billingAccountId = await gatewayBillingAccountFilter(c, "type", "from", "to");
    const from = c.req.query("from");
    const to = effectiveCutoff(c.req.query("to"));
    const fetchPage = async (offset: number | null): Promise<CsvPage<Row, number>> => {
      const currentOffset = offset ?? 0;
      const query = new URLSearchParams({
        limit: String(exportPageSize),
        offset: String(currentOffset),
      });
      if (billingAccountId) query.set("billing_account_id", billingAccountId);
      if (from) query.set("from", from);
      if (to) query.set("to", to);
      const raw = (await deps.gateway.request(
        "auditor",
        "GET",
        `/internal/v1/console/enterprise-overruns?${query}`,
      )) as { items?: Row[]; total?: number };
      const mapped = await mapBillingAccounts(raw.items ?? []);
      const memberById = await resolveEnterpriseMemberDirectory(
        deps.db,
        mapped.map((row) => (typeof row.member_id === "string" ? row.member_id : null)),
      );
      const enriched = mapped.map((row) => {
        const member =
          typeof row.member_id === "string" ? memberById.get(row.member_id) : undefined;
        return {
          ...row,
          member_display_name: member?.display_name ?? "",
          member_email: member?.email ?? "",
        };
      });
      const nextOffset = currentOffset + enriched.length;
      const total = raw.total ?? 0;
      return {
        items: enriched,
        next_cursor: enriched.length > 0 && nextOffset < total ? nextOffset : null,
      };
    };
    const body = await streamCsv(
      enterpriseOverrunColumns,
      (row) => [
        row.created_at,
        row.request_id,
        row.org_name ?? "",
        row.billing_account_name ?? "",
        row.billing_account_id,
        row.member_display_name ?? "",
        row.member_email ?? "",
        row.member_id,
        row.currency,
        safeFormatAtoms(row.authorized_atoms),
        safeFormatAtoms(row.actual_atoms),
        safeFormatAtoms(row.overrun_atoms),
      ],
      fetchPage,
      signal,
    );
    return new Response(body, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="enterprise-overruns-${dateStamp}.csv"`,
      },
    });
  });
}
