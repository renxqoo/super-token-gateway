import {
  creditWalletSchema,
  creditPolicySchema,
  adjustWalletSchema,
  setWalletFreezeSchema,
  refundChargeSchema,
  adjustChargeSchema,
  rechargeSupplierSchema,
  adjustSupplierBalanceSchema,
  resolveRequestSchema,
  resolveSupplierAttemptSchema,
  reconciliationPolicySchema,
  billingAccountFilter,
  financeListPagination,
  ledgerEntryListPagination,
  parseIsoRange,
  claimEventsSchema,
  requireConsumer,
  ackEventsSchema,
} from "./internal-finance-schemas.ts";
import {
  parseUuid,
  parseBody,
  currencySchema,
  positiveAtomsSchema,
  nonNegativeAtomsSchema,
} from "./internal-request.ts";
import type {
  LotKind,
  WalletPolicy,
  AsyncTaskStatus,
  AsyncTaskRefundEligibility,
} from "@gateway/ledger";
import type { Usage } from "@gateway/ai/values";
import { z } from "zod";
import {
  assertKnownQueryParameters,
  SUPPLIER_BALANCE_QUERY_PATH,
  supplierBalanceAccountIdsSchema,
} from "@gateway/contracts";
import type { InternalApiDeps, InternalJsonRoute, InternalRoute } from "./internal-route-types.ts";
import { createInferenceRequestLogReader } from "@gateway/ledger";

export function registerInternalFinanceRoutes({
  jsonRoute,
  deps,
  route,
  onConfigUpdated,
}: {
  jsonRoute: InternalJsonRoute;
  deps: InternalApiDeps;
  route: InternalRoute;
  onConfigUpdated: (epoch: number) => Promise<void>;
}) {
  jsonRoute(
    "POST",
    "/internal/v1/wallet-transfers",
    "finance",
    z.strictObject({
      external_ref: z.uuid().toLowerCase(),
      actor_id: z.uuid().toLowerCase(),
      source_account_id: z.uuid().toLowerCase(),
      target_account_id: z.uuid().toLowerCase(),
      source_user_id: z.uuid().toLowerCase(),
      target_user_id: z.uuid().toLowerCase(),
      currency: currencySchema,
      amount_atoms: positiveAtomsSchema,
      reason: z.string().trim().min(1).max(500),
    }),
    async (c, body) => c.json(await deps.ledger.transferWallet(body)),
  );

  route("GET", "/internal/v1/wallet-transfers", "auditor", async (c) => {
    const query = parseBody(
      z.strictObject({
        reference: z.uuid().optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
        offset: z.coerce.number().int().nonnegative().default(0),
      }),
      c.req.query(),
    );
    return c.json(await deps.ledger.listWalletTransfers(query));
  });

  route("GET", "/internal/v1/wallets/:billingAccountId/transfer-balance", "auditor", async (c) => {
    const id = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { currency } = parseBody(z.strictObject({ currency: currencySchema }), c.req.query());
    return c.json(await deps.ledger.getTransferBalance(id, currency));
  });

  for (const receiptOnly of [false, true]) {
    jsonRoute(
      "POST",
      `/internal/v1/wallets/:billingAccountId/credits${receiptOnly ? "/receipt" : ""}`,
      "finance",
      creditWalletSchema,
      async (c, body) => {
        const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
        const res = await deps.ledger.creditWallet(
          {
            billing_account_id: billingAccountId,
            currency: body.currency,
            external_ref: body.external_ref,
            amount_atoms: body.amount_atoms,
            kind: body.kind as LotKind,
            ...(body.priority !== undefined ? { priority: body.priority } : {}),
            expires_at: body.expires_at ?? null,
            ...(body.models ? { models: body.models } : {}),
            ...(body.operations ? { operations: body.operations } : {}),
            ...(body.reason ? { reason: body.reason } : {}),
          },
          receiptOnly,
        );
        return c.json(res);
      },
    );
  }

  jsonRoute(
    "POST",
    "/internal/v1/wallets/:billingAccountId/point-purchases/:orderId/credit-block",
    "finance",
    z.strictObject({}),
    async (c) => {
      const accountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
      const orderId = parseUuid(c.req.param("orderId"), "orderId");
      await deps.ledger.blockPointPurchaseCredit(accountId, orderId);
      return c.json({ blocked: true });
    },
  );

  jsonRoute(
    "POST",
    "/internal/v1/wallets/:billingAccountId/credit-policy",
    "finance",
    creditPolicySchema,
    async (c, body) => {
      const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
      const res = await deps.ledger.configureWalletCredit({
        billing_account_id: billingAccountId,
        currency: body.currency,
        expected_version: body.expected_version,
        credit_limit_atoms: body.credit_limit_atoms,
        ...(body.policy ? { policy: body.policy as WalletPolicy } : {}),
      });
      return c.json(res);
    },
  );

  jsonRoute(
    "POST",
    "/internal/v1/wallets/:billingAccountId/point-refunds/:refundId/finalize",
    "finance",
    z.strictObject({}),
    async (c) => {
      const accountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
      const refundId = parseUuid(c.req.param("refundId"), "refundId");
      await deps.ledger.finalizePointRefund(accountId, refundId);
      return c.json({ finalized: true });
    },
  );

  jsonRoute(
    "POST",
    "/internal/v1/wallets/:billingAccountId/adjustments",
    "finance",
    adjustWalletSchema,
    async (c, body) => {
      const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
      const res = await deps.ledger.adjustWallet({
        billing_account_id: billingAccountId,
        currency: body.currency,
        external_ref: body.external_ref,
        delta_atoms: body.delta_atoms,
        ...(body.lot_kind ? { lot_kind: body.lot_kind as LotKind } : {}),
        ...(body.force_debt !== undefined ? { force_debt: body.force_debt } : {}),
        ...(body.target_lot_id ? { target_lot_id: body.target_lot_id } : {}),
        ...(body.reverse_adjustment_ref
          ? { reverse_adjustment_ref: body.reverse_adjustment_ref }
          : {}),
        ...(body.point_refund_debit ? { point_refund_debit: true } : {}),
        reason: body.reason,
        actor: c.get("principal").id,
      });
      return c.json(res);
    },
  );

  jsonRoute(
    "POST",
    "/internal/v1/wallets/:billingAccountId/freeze",
    "finance",
    setWalletFreezeSchema,
    async (c, body) => {
      const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
      const res = await deps.ledger.setWalletFreeze({
        billing_account_id: billingAccountId,
        currency: body.currency,
        frozen: body.frozen,
        reason: body.reason,
        actor: c.get("principal").id,
      });
      return c.json(res);
    },
  );

  jsonRoute(
    "POST",
    "/internal/v1/wallet-lots/query",
    "auditor",
    z.strictObject({ lot_ids: z.array(z.uuid()).min(1).max(500) }),
    async (c, body) => c.json({ items: await deps.ledger.getLots(body.lot_ids) }),
    { audit: false },
  );

  jsonRoute(
    "POST",
    "/internal/v1/wallets/query",
    "auditor",
    z.strictObject({ billing_account_ids: z.array(z.uuid()).min(1).max(200) }),
    async (c, body) =>
      c.json({ items: await deps.ledger.listWalletSummaries(body.billing_account_ids) }),
    { audit: false },
  );

  route("GET", "/internal/v1/wallets/:billingAccountId", "auditor", async (c) => {
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const currency = parseBody(currencySchema, c.req.query("currency") ?? "USD");
    const includeLots = c.req.query("include_lots") === "true";
    const lotScope = parseBody(
      z.enum(["all", "pool", "member"]).default("all"),
      c.req.query("lot_scope"),
    );
    const wallet = includeLots
      ? await deps.ledger.getWalletWithLots(billingAccountId, currency, lotScope)
      : await deps.ledger.getWallet(billingAccountId, currency);
    if (!wallet) return c.json({ error: { code: "not_found", message: "Wallet not found" } }, 404);
    return c.json(wallet);
  });

  jsonRoute(
    "POST",
    "/internal/v1/charges/:chargeId/refunds",
    "finance",
    refundChargeSchema,
    async (c, body) => {
      const chargeId = parseUuid(c.req.param("chargeId"), "chargeId");
      const res = await deps.ledger.refundCharge({
        charge_id: chargeId,
        external_ref: body.external_ref,
        amount_atoms: body.amount_atoms,
        reason: body.reason,
      });
      return c.json(res);
    },
  );

  jsonRoute(
    "POST",
    "/internal/v1/charges/:chargeId/adjustments",
    "finance",
    adjustChargeSchema,
    async (c, body) => {
      const chargeId = parseUuid(c.req.param("chargeId"), "chargeId");
      const res = await deps.ledger.adjustCharge({
        charge_id: chargeId,
        external_ref: body.external_ref,
        delta_atoms: body.delta_atoms,
        reason: body.reason,
      });
      return c.json(res);
    },
  );

  jsonRoute(
    "POST",
    "/internal/v1/upstream-accounts/:accountId/recharges",
    "finance",
    rechargeSupplierSchema,
    async (c, body) => {
      const accountId = parseUuid(c.req.param("accountId"), "accountId").toLowerCase();
      const { funding_revision, ...res } = await deps.ledger.rechargeSupplier({
        account_id: accountId,
        currency: body.currency,
        external_ref: body.external_ref,
        amount_atoms: body.amount_atoms,
        ...(body.reason ? { reason: body.reason } : {}),
      });
      if (funding_revision !== undefined) {
        deps.cluster.supplierFunding.record({
          kind: "recharged",
          account_id: accountId,
          currency: body.currency,
          revision: funding_revision,
        });
      }
      return c.json(res);
    },
  );

  jsonRoute(
    "POST",
    "/internal/v1/upstream-accounts/:accountId/adjustments",
    "finance",
    adjustSupplierBalanceSchema,
    async (c, body) => {
      const accountId = parseUuid(c.req.param("accountId"), "accountId");
      const res = await deps.ledger.adjustSupplierBalance({
        account_id: accountId,
        currency: body.currency,
        external_ref: body.external_ref,
        delta_atoms: body.delta_atoms,
        ...(body.allow_negative !== undefined ? { allow_negative: body.allow_negative } : {}),
        reason: body.reason,
        actor: c.get("principal").id,
      });
      if (res.config_epoch !== undefined) {
        await onConfigUpdated(res.config_epoch);
      }
      return c.json(res);
    },
  );

  route("GET", "/internal/v1/upstream-accounts/:accountId/balance", "auditor", async (c) => {
    const accountId = parseUuid(c.req.param("accountId"), "accountId");
    const currency = parseBody(currencySchema, c.req.query("currency") ?? "USD");
    const bal = await deps.ledger.getSupplierBalance(accountId, currency);
    return c.json(bal);
  });

  route("GET", SUPPLIER_BALANCE_QUERY_PATH, "auditor", async (c) => {
    assertKnownQueryParameters(c.req.query(), ["account_ids"]);
    const [raw, repeated] = c.req.queries("account_ids") ?? [];
    const accountIds = parseBody(
      supplierBalanceAccountIdsSchema,
      raw && repeated === undefined ? raw.split(",") : [],
    );
    return c.json({ items: await deps.ledger.listSupplierBalances(accountIds) });
  });

  jsonRoute(
    "POST",
    "/internal/v1/requests/:requestId/resolve",
    "finance",
    resolveRequestSchema,
    async (c, body) => {
      const requestId = parseUuid(c.req.param("requestId"), "requestId");
      const res = await deps.ledger.resolveRequest({
        request_id: requestId,
        ...(body.expected_sequence !== undefined && { expected_sequence: body.expected_sequence }),
        ...(body.operation_id && { operation_id: body.operation_id }),
        ...(body.scope && { scope: body.scope }),
        ...(body.evidence_ref && { evidence_ref: body.evidence_ref }),
        action: body.action,
        ...(body.billing_price_id ? { billing_price_id: body.billing_price_id } : {}),
        ...(body.usage ? { usage: body.usage as Usage } : {}),
        ...(body.supplier_cost_atoms ? { supplier_cost_atoms: body.supplier_cost_atoms } : {}),
        ...(body.supplier_cost_version_id
          ? { supplier_cost_version_id: body.supplier_cost_version_id }
          : {}),
        reason: body.reason,
        actor: c.get("principal").id,
      });
      return c.json(res);
    },
  );

  jsonRoute(
    "POST",
    "/internal/v1/requests/:requestId/attempts/:attemptId/resolve",
    "finance",
    resolveSupplierAttemptSchema,
    async (c, body) => {
      const requestId = parseUuid(c.req.param("requestId"), "requestId");
      const attemptId = parseUuid(c.req.param("attemptId"), "attemptId");
      const result = await deps.ledger.resolveSupplierAttempt({
        ...body,
        actor: c.get("principal").id,
        request_id: requestId,
        attempt_id: attemptId,
      });
      if (result.ok) {
        if (result.config_epoch !== undefined) {
          await onConfigUpdated(result.config_epoch);
        }
        return c.json({ replayed: result.replayed, state: result.state });
      }
      const status =
        result.code === "supplier_attempt_not_found"
          ? 404
          : result.code === "supplier_attempt_conflict"
            ? 409
            : 422;
      return c.json(
        { error: { code: result.code, message: "Supplier attempt resolution failed" } },
        status,
      );
    },
  );

  jsonRoute(
    "PUT",
    "/internal/v1/reconciliation/budgets/:currency",
    "finance",
    z.object({ limit_atoms: nonNegativeAtomsSchema }).strict(),
    async (c, body) => {
      const currency = parseBody(currencySchema, c.req.param("currency"));
      const result = await deps.ledger.putReconciliationBudget(currency, body.limit_atoms);
      return result
        ? c.json(result)
        : c.json(
            {
              error: {
                code: "reconciliation_budget_conflict",
                message: "Budget is below recorded commitments",
              },
            },
            409,
          );
    },
  );

  jsonRoute(
    "PUT",
    "/internal/v1/reconciliation/policies",
    "finance",
    reconciliationPolicySchema,
    async (c, body) => {
      const result = await deps.ledger.putReconciliationPolicy(body);
      return result
        ? c.json(result)
        : c.json(
            {
              error: {
                code: "reconciliation_policy_conflict",
                message: "Policy scope or available budget is invalid",
              },
            },
            409,
          );
    },
  );

  route("GET", "/internal/v1/reconciliation/budgets", "auditor", async (c) => {
    assertKnownQueryParameters(c.req.query(), []);
    return c.json({ items: await deps.ledger.listReconciliationBudgets() });
  });

  route("GET", "/internal/v1/reconciliation/policies", "auditor", async (c) => {
    assertKnownQueryParameters(c.req.query(), []);
    return c.json({ items: await deps.ledger.listReconciliationPolicies() });
  });

  route("GET", "/internal/v1/reconciliation/cases", "auditor", async (c) => {
    assertKnownQueryParameters(c.req.query(), [
      "limit",
      "offset",
      "min_age_days",
      "filter",
      "billing_account_id",
      "account_id",
      "channel_id",
      "request_id",
    ]);
    const limit = parseBody(z.coerce.number().int().min(1).max(500), c.req.query("limit") ?? "100");
    const offset = parseBody(
      z.coerce.number().int().min(0).max(1_000_000),
      c.req.query("offset") ?? "0",
    );
    const days = parseBody(
      z.coerce.number().int().min(0).max(36500),
      c.req.query("min_age_days") ?? "0",
    );
    const filter = c.req.query("filter");
    const parsedFilter = filter
      ? parseBody(z.enum(["all", "overrun", "unknown", "review", "released"]), filter)
      : "all";
    const billingAccountId = c.req.query("billing_account_id");
    const accountId = c.req.query("account_id");
    const channelId = c.req.query("channel_id");
    const requestId = c.req.query("request_id");
    const res = await deps.ledger.queryReconciliationCases({
      limit,
      offset,
      min_age_days: days,
      filter: parsedFilter,
      ...(billingAccountId
        ? { billing_account_id: parseUuid(billingAccountId, "billing_account_id") }
        : {}),
      ...(accountId ? { account_id: parseUuid(accountId, "account_id") } : {}),
      ...(channelId ? { channel_id: parseUuid(channelId, "channel_id") } : {}),
      ...(requestId ? { request_id: parseUuid(requestId, "request_id") } : {}),
    });
    return c.json(res);
  });

  route("GET", "/internal/v1/charges", "auditor", async (c) => {
    const billingAccountId = billingAccountFilter(
      c,
      "api_key_id",
      "member_id",
      "request_id",
      "outcome",
      "from",
      "to",
      "limit",
      "offset",
      "pagination",
      "before_created_at",
      "before_id",
      "include_settlement_basis",
    );
    const apiKeyId = c.req.query("api_key_id");
    const memberId = c.req.query("member_id");
    const requestId = c.req.query("request_id");
    const outcome = c.req.query("outcome");
    const from = c.req.query("from");
    const to = c.req.query("to");
    const res = await deps.queries.listCharges({
      includeSettlementBasis: c.req.query("include_settlement_basis") === "true",
      ...(billingAccountId ? { billing_account_id: billingAccountId } : {}),
      ...(apiKeyId ? { api_key_id: parseUuid(apiKeyId, "api_key_id") } : {}),
      ...(memberId ? { member_id: parseUuid(memberId, "member_id") } : {}),
      ...(requestId ? { request_id: parseUuid(requestId, "request_id") } : {}),
      ...(outcome
        ? {
            outcome: parseBody(
              z.enum(["SETTLED", "RELEASED", "DEBT", "MODERATION_BLOCKED", "UNKNOWN_RESOLVED"]),
              outcome,
            ),
          }
        : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...financeListPagination(c),
    });
    return c.json(res);
  });

  route("GET", "/internal/v1/async-tasks", "auditor", async (c) => {
    const billingAccountId = billingAccountFilter(
      c,
      "status",
      "refund_eligibility",
      "member_id",
      "limit",
      "offset",
    );
    const status = c.req.query("status");
    const eligibility = c.req.query("refund_eligibility");
    const memberId = c.req.query("member_id");
    const limit = c.req.query("limit") ? Number(c.req.query("limit")) : undefined;
    const offset = c.req.query("offset") ? Number(c.req.query("offset")) : undefined;
    const res = await deps.asyncTasks.listTasks({
      ...(billingAccountId ? { billing_account_id: billingAccountId } : {}),
      ...(memberId ? { member_id: parseUuid(memberId, "member_id") } : {}),
      ...(status
        ? {
            status: parseBody(
              z.enum(["QUEUED", "PROCESSING", "SUCCEEDED", "FAILED", "CANCELLED"]),
              status,
            ) as AsyncTaskStatus,
          }
        : {}),
      ...(eligibility
        ? {
            refund_eligibility: parseBody(
              z.enum([
                "PENDING",
                "AUTO_REFUNDED",
                "DENIED_USER_CANCELLED",
                "DENIED_POLICY_OR_CLIENT",
                "DENIED_UPSTREAM_BILLED",
                "DENIED_ABUSE_LIMIT",
                "MANUAL_REVIEW",
                "NOT_APPLICABLE",
              ]),
              eligibility,
            ) as AsyncTaskRefundEligibility,
          }
        : {}),
      ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
      ...(offset !== undefined && Number.isFinite(offset) ? { offset } : {}),
    });
    return c.json(res);
  });

  route("GET", "/internal/v1/funding-operations", "auditor", async (c) => {
    const side = c.req.query("side");
    const entityId = c.req.query("entity_id");
    const billingAccountId = billingAccountFilter(
      c,
      "side",
      "entity_id",
      "account_id",
      "kind",
      "currency",
      "from",
      "to",
      "limit",
      "offset",
      "pagination",
      "before_created_at",
      "before_id",
    );
    const accountId = c.req.query("account_id");
    const kind = c.req.query("kind");
    const currency = c.req.query("currency");
    const from = c.req.query("from");
    const to = c.req.query("to");
    const res = await deps.queries.listFundingOperations({
      ...(side ? { side: parseBody(z.enum(["CUSTOMER", "SUPPLIER"]), side) } : {}),
      ...(entityId ? { entity_id: parseUuid(entityId, "entity_id") } : {}),
      ...(billingAccountId ? { billing_account_id: billingAccountId } : {}),
      ...(accountId ? { account_id: parseUuid(accountId, "account_id") } : {}),
      ...(kind
        ? {
            kind: parseBody(
              z.enum(["CREDIT", "REFUND", "ADJUST", "SUPPLIER_RECHARGE", "SUPPLIER_ADJUST"]),
              kind,
            ),
          }
        : {}),
      ...(currency ? { currency: parseBody(currencySchema, currency) } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...financeListPagination(c),
    });
    return c.json(res);
  });

  route("GET", "/internal/v1/finance/summary", "auditor", async (c) => {
    const billingAccountId = billingAccountFilter(c, "currency", "from", "to");
    const currency = c.req.query("currency");
    const { from, to } = parseIsoRange(c);
    const res = await deps.queries.getFinanceSummary({
      ...(billingAccountId ? { billing_account_id: billingAccountId } : {}),
      ...(currency ? { currency: parseBody(currencySchema, currency) } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
    });
    return c.json(res);
  });

  route("GET", "/internal/v1/finance/statements/suppliers", "auditor", async (c) => {
    assertKnownQueryParameters(c.req.query(), ["account_id", "currency", "from", "to"]);
    const accountId = c.req.query("account_id");
    const currency = c.req.query("currency");
    const { from, to } = parseIsoRange(c);
    const res = await deps.queries.getSupplierPeriodStatement({
      ...(accountId ? { account_id: parseUuid(accountId, "account_id") } : {}),
      ...(currency ? { currency: parseBody(currencySchema, currency) } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
    });
    return c.json(res);
  });

  route("GET", "/internal/v1/finance/statements/customers", "auditor", async (c) => {
    const billingAccountId = billingAccountFilter(
      c,
      "currency",
      "from",
      "to",
      "limit",
      "offset",
      "order",
    );
    const currency = c.req.query("currency");
    const { from, to } = parseIsoRange(c);
    const limit = parseBody(z.coerce.number().int().min(1).max(200), c.req.query("limit") ?? "50");
    const offset = parseBody(
      z.coerce.number().int().min(0).max(1_000_000),
      c.req.query("offset") ?? "0",
    );
    const order = c.req.query("order");
    const parsedOrder = order ? parseBody(z.enum(["activity", "account"]), order) : undefined;
    const res = await deps.queries.getCustomerPeriodStatement({
      ...(billingAccountId ? { billing_account_id: billingAccountId } : {}),
      ...(currency ? { currency: parseBody(currencySchema, currency) } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(parsedOrder ? { order: parsedOrder } : {}),
      limit,
      offset,
    });
    return c.json(res);
  });

  route("GET", "/internal/v1/ledger-entries", "auditor", async (c) => {
    assertKnownQueryParameters(c.req.query(), [
      "side",
      "entity_id",
      "journal_id",
      "request_id",
      "kind",
      "from",
      "to",
      "limit",
      "offset",
      "pagination",
      "before_created_at",
      "before_journal_id",
      "before_ordinal",
    ]);
    const side = c.req.query("side");
    const entityId = c.req.query("entity_id");
    const requestId = c.req.query("request_id");
    const kind = c.req.query("kind");
    const { from, to } = parseIsoRange(c);
    const journalId = c.req.query("journal_id");
    const res = await deps.queries.listLedgerEntries({
      ...(journalId ? { journal_id: parseUuid(journalId, "journal_id") } : {}),
      ...(side ? { side: parseBody(z.enum(["CUSTOMER", "SUPPLIER"]), side) } : {}),
      ...(entityId ? { entity_id: parseUuid(entityId, "entity_id") } : {}),
      ...(requestId ? { request_id: parseUuid(requestId, "request_id") } : {}),
      ...(kind ? { kind } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...ledgerEntryListPagination(c),
    });
    return c.json(res);
  });

  route("GET", "/internal/v1/holds", "auditor", async (c) => {
    const state = c.req.query("state");
    const billingAccountId = billingAccountFilter(c, "state", "limit", "offset");
    const limit = c.req.query("limit") ? Number(c.req.query("limit")) : undefined;
    const offset = c.req.query("offset") ? Number(c.req.query("offset")) : undefined;
    const res = await deps.queries.listHolds({
      ...(state
        ? {
            state: parseBody(z.enum(["HELD", "SETTLED", "RELEASED", "UNKNOWN", "CONFLICT"]), state),
          }
        : {}),
      ...(billingAccountId ? { billing_account_id: billingAccountId } : {}),
      ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
      ...(offset !== undefined && Number.isFinite(offset) ? { offset } : {}),
    });
    return c.json(res);
  });

  route("GET", "/internal/v1/requests/:requestId", "auditor", async (c) => {
    const requestId = parseUuid(c.req.param("requestId"), "requestId");
    const [billing, diagnostics] = await Promise.all([
      deps.queries.getRequestBilling(requestId, true),
      createInferenceRequestLogReader(deps.db).diagnostics(requestId),
    ]);
    if (!billing.hold && !billing.charge && !diagnostics) {
      return c.json({ error: { code: "not_found", message: "Request not found" } }, 404);
    }
    const metering_decisions = billing.hold?.meteringSequence
      ? await deps.db`
      SELECT sequence,attempt_id,recorded_at,decision FROM public.billing_metering_decisions
      WHERE request_id=${requestId} AND sequence<=${billing.hold.meteringSequence} ORDER BY sequence`
      : [];
    return c.json({ ...billing, diagnostics, metering_decisions });
  });

  jsonRoute("POST", "/internal/v1/events/claim", "events", claimEventsSchema, async (c, body) => {
    requireConsumer(c, body.consumer);
    const res = await deps.ledger.claimOutboxEvents(body.consumer, body.limit);
    return c.json(res);
  });

  jsonRoute("POST", "/internal/v1/events/ack", "events", ackEventsSchema, async (c, body) => {
    requireConsumer(c, body.consumer);
    const ok = await deps.ledger.ackOutboxEvents(body.consumer, body.lease_token, body.through_seq);
    return c.json({ ok });
  });

  route("GET", "/internal/v1/audit/conservation", "auditor", async (c) => {
    const audit = await deps.ledger.auditConservation();
    return c.json(audit, audit.ok ? 200 : 500);
  });
}
