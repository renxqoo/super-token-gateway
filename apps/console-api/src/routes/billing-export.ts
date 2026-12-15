import { Hono } from "hono";
import { GatewayError } from "@gateway/contracts";
import { canReadEnterpriseFinance, requireBillingAccountAccess } from "../auth.ts";
import { streamCsv, type CsvPage } from "./csv.ts";
import {
  enrichChargeAmountDecimals,
  parseUuid,
  requireClientAuth,
  safeFormatAtoms,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

type Row = Record<string, unknown>;
type Cursor = { before_created_at: string; before_id: string };
type Page = CsvPage<Row, Cursor>;

const exportPageSize = 200;
const chargeColumns =
  "id,request_id,model,operation,outcome,currency,customer_decimal,created_at,refunded_decimal,net_customer_decimal";
const transactionColumns = "id,kind,currency,amount_decimal,external_ref,reason,created_at";

function transactionCells(item: Row) {
  return [
    item.id,
    item.kind,
    item.currency,
    safeFormatAtoms(item.amount_atoms),
    item.external_ref,
    item.reason,
    item.created_at,
  ];
}

function chargeCells(item: Row) {
  const amounts = enrichChargeAmountDecimals(item);
  return [
    item.id,
    item.requestId ?? item.request_id,
    item.model,
    item.operation,
    item.outcome,
    item.currency,
    amounts.customer_decimal,
    item.createdAt ?? item.created_at,
    amounts.refunded_decimal,
    amounts.net_customer_decimal,
  ];
}

export function createBillingExportRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  app.get("/billing-accounts/:billingAccountId/export", requireClientAuth(deps), async (c) => {
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { billingAccount, role, enterpriseMemberId } = await requireBillingAccountAccess(
      deps.orm,
      c.get("user").id,
      billingAccountId,
    );
    const kind = c.req.query("type") === "transactions" ? "transactions" : "charges";
    if (kind === "transactions" && enterpriseMemberId && !canReadEnterpriseFinance(role)) {
      throw new GatewayError(403, "forbidden", "Requires enterprise financial permission");
    }
    const query = c.req.query();
    if (
      kind === "transactions" &&
      query.kind &&
      !["CREDIT", "REFUND", "ADJUST"].includes(query.kind)
    ) {
      throw new GatewayError(400, "validation_error", "kind must be CREDIT, REFUND, or ADJUST");
    }
    const cutoff = new Date().toISOString();
    const to =
      query.to && (Number.isNaN(Date.parse(query.to)) || Date.parse(query.to) < Date.parse(cutoff))
        ? query.to
        : cutoff;
    const fetchPage = async (cursor: Cursor | null): Promise<Page> => {
      if (!billingAccount.gatewaySynced) return { items: [], next_cursor: null };
      const page = {
        billing_account_id: billingAccount.gatewayBillingAccountId,
        from: query.from,
        to,
        limit: String(exportPageSize),
        pagination: "keyset",
        ...cursor,
      };
      if (kind === "transactions") {
        return (await deps.gateway.listFundingOperations({
          ...page,
          side: "CUSTOMER",
          kind: query.kind,
        })) as Page;
      }
      return (await deps.gateway.listCharges({
        ...page,
        member_id: canReadEnterpriseFinance(role) ? undefined : (enterpriseMemberId ?? undefined),
        api_key_id: query.api_key_id,
        request_id: query.request_id,
        model: query.model,
        outcome: query.outcome,
      })) as Page;
    };
    const body = await streamCsv(
      kind === "transactions" ? transactionColumns : chargeColumns,
      kind === "transactions" ? transactionCells : chargeCells,
      fetchPage,
      c.req.raw.signal,
    );
    return new Response(body, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${kind}-${billingAccountId}.csv"`,
      },
    });
  });
  return app;
}
