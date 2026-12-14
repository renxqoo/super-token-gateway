import { z } from "zod";
import {
  positiveAtomsSchema,
  positiveDecimalSchema,
  signedAtomsSchema,
  signedDecimalSchema,
  parseLimitOffset,
  parseJsonBody,
  parseUuid,
  resolveAtomsAmount,
  safeFormatAtoms,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";
import { upstreamAccounts, channels } from "../db/schema.ts";
import {
  and,
  desc,
  eq,
  getTableColumns,
  ilike,
  or,
  sql,
  type SQL as DrizzleSQL,
} from "drizzle-orm";
import { recordAuditLog, maskSecret } from "../auth.ts";
import {
  channelAdapterConfigSchema as sharedChannelAdapterConfigSchema,
  channelRoutingPolicySchema,
  channelStateSchema,
  fiatCurrencySchema,
  GatewayError,
  supplierAccountingId,
  supplierReceiptReviewOffset,
  supplierReceiptReviewStatus,
  supplierReceiptDecisionSchema,
  supplierReceiptImportSchema,
  supplierAccountingPreflightSchema,
  supplierAccountingWriteSchema,
  SUPPLIER_BALANCE_QUERY_LIMIT,
  type SupplierCurrencyBalanceView,
} from "@gateway/contracts";
import { AMOUNT_DECIMALS } from "@gateway/kernel";
import { Hono } from "hono";
import { previewSupplierWebhook } from "./supplier-receipt-webhooks.ts";

const createUpstreamAccountSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    state: z.enum(["ACTIVE", "DISABLED", "RECONCILE_REQUIRED"]).default("ACTIVE"),
  })
  .strict();

const updateUpstreamAccountSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    state: z.enum(["ACTIVE", "DISABLED", "RECONCILE_REQUIRED"]).optional(),
    expected_state: z.enum(["ACTIVE", "DISABLED", "RECONCILE_REQUIRED"]).optional(),
  })
  .strict();

const rechargeSupplierSchema = z
  .object({
    currency: fiatCurrencySchema.default("USD"),
    external_ref: z.string().min(1).max(200),
    amount_atoms: positiveAtomsSchema.optional(),
    amount_decimal: positiveDecimalSchema.optional(),
    reason: z.string().max(500).optional(),
  })
  .strict();

const adjustSupplierSchema = z
  .object({
    currency: fiatCurrencySchema.default("USD"),
    external_ref: z.string().min(1).max(200),
    delta_atoms: signedAtomsSchema.optional(),
    delta_decimal: signedDecimalSchema.optional(),
    allow_negative: z.boolean().optional(),
    reason: z.string().min(1).max(500),
  })
  .strict();

const channelAdapterConfigSchema = z
  .unknown()
  .superRefine((value, ctx) => {
    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.hasOwn(value, "balance_query")
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["balance_query"],
        message: "Configure balance queries in the account accounting connections",
      });
    }
  })
  .pipe(sharedChannelAdapterConfigSchema);

const createChannelSchema = z
  .object({
    account_id: z.uuid(),
    name: z.string().trim().min(1).max(120),
    adapter_version_id: z.uuid(),
    base_url: z.url().max(1000),
    api_key: z.string().max(16384).default(""),
    rpm: z.number().int().min(1).max(10_000_000).default(1_000_000),
    concurrency: z.number().int().min(1).max(100_000).default(1000),
    routing_policy: channelRoutingPolicySchema.default({}),
    adapter_config: channelAdapterConfigSchema.default({}),
  })
  .strict();

const updateChannelSchema = z
  .object({
    account_id: z.uuid().optional(),
    name: z.string().trim().min(1).max(120).optional(),
    base_url: z.url().max(1000).optional(),
    api_key: z.string().max(16384).optional(),
    rpm: z.number().int().min(1).max(10_000_000).optional(),
    concurrency: z.number().int().min(1).max(100_000).optional(),
    state: z.enum(["ACTIVE", "PAUSED"]).optional(),
    expected_connection_revision: z.number().int().positive().optional(),
    routing_policy: channelRoutingPolicySchema.optional(),
    adapter_config: channelAdapterConfigSchema.optional(),
  })
  .strict();

function formatSupplierBalance(bal: SupplierCurrencyBalanceView) {
  return {
    ...bal,
    scale: AMOUNT_DECIMALS,
    balance_decimal: safeFormatAtoms(bal.balance_atoms),
    reserved_decimal: safeFormatAtoms(bal.reserved_atoms),
    spent_decimal: safeFormatAtoms(bal.spent_atoms),
  };
}

export function registerAdminUpstreamRoutes({
  app,
  deps,
}: {
  app: Hono<ConsoleEnv>;
  deps: ConsoleDeps;
}) {
  app.get("/upstream-accounts", async (c) => {
    const { limit, offset } = parseLimitOffset(c, 100, SUPPLIER_BALANCE_QUERY_LIMIT);
    const search = c.req.query("search")?.trim();
    const state = c.req.query("state")?.trim();
    const conds: DrizzleSQL[] = [];
    if (search) {
      conds.push(
        or(
          ilike(upstreamAccounts.name, `%${search}%`),
          ilike(sql`${upstreamAccounts.id}::text`, `%${search}%`),
        )!,
      );
    }
    const where = conds.length > 0 ? and(...conds) : undefined;
    const filterByState =
      state === "ACTIVE" || state === "DISABLED" || state === "RECONCILE_REQUIRED";
    const selectCols = {
      ...getTableColumns(upstreamAccounts),
      channel_count: sql<number>`(SELECT count(*)::int FROM public.channels ch WHERE ch.account_id = "upstream_accounts"."id")`,
      enabled_channel_count: sql<number>`(SELECT count(*)::int FROM public.channels ch WHERE ch.account_id = "upstream_accounts"."id" AND ch.state = 'ACTIVE')`,
      onboarding_pending: sql<boolean>`EXISTS (SELECT FROM public.channels ch WHERE ch.account_id = "upstream_accounts"."id" AND ch.state = 'DRAFT' AND
        (ch.verified_connection_revision IS DISTINCT FROM ch.connection_revision OR ch.sync_status <> 'SYNCED'))`,
      onboarding_verified: sql<boolean>`EXISTS (SELECT FROM public.channels ch WHERE ch.account_id = "upstream_accounts"."id" AND ch.state = 'DRAFT'
        AND ch.verified_connection_revision = ch.connection_revision AND ch.sync_status = 'SYNCED')`,
    };
    const [localItems, countRows] = filterByState
      ? [
          await deps.orm
            .select(selectCols)
            .from(upstreamAccounts)
            .where(where)
            .orderBy(desc(upstreamAccounts.createdAt), upstreamAccounts.id),
          [],
        ]
      : await Promise.all([
          deps.orm
            .select(selectCols)
            .from(upstreamAccounts)
            .where(where)
            .orderBy(desc(upstreamAccounts.createdAt), upstreamAccounts.id)
            .limit(limit)
            .offset(offset),
          deps.orm
            .select({ total: sql<number>`count(*)::int` })
            .from(upstreamAccounts)
            .where(where),
        ]);
    if (localItems.length === 0) {
      return c.json({
        items: [],
        total: filterByState ? 0 : Number(countRows[0]?.total ?? 0),
        limit,
        offset,
        gateway_state_available: true,
        catalogStale: c.get("catalogStale"),
      });
    }
    const requestedIds = localItems.map(({ id }) => id);
    const balancesById = new Map<
      string,
      {
        account_id: string;
        state: "ACTIVE" | "DISABLED" | "RECONCILE_REQUIRED";
        balances: SupplierCurrencyBalanceView[];
      }
    >();
    let balanceFetchOk = true;
    for (let i = 0; i < requestedIds.length; i += SUPPLIER_BALANCE_QUERY_LIMIT) {
      const page = await deps.gateway
        .listSupplierBalances(requestedIds.slice(i, i + SUPPLIER_BALANCE_QUERY_LIMIT))
        .catch(() => null);
      if (!page) {
        balanceFetchOk = false;
        break;
      }
      for (const item of page.items) balancesById.set(item.account_id, item);
    }
    const directory = balanceFetchOk
      ? null
      : await deps.gateway.listUpstreamAccounts().catch(() => null);
    if (filterByState && !balanceFetchOk && directory === null) {
      throw new GatewayError(
        503,
        "upstream_state_unavailable",
        "State filter requires live gateway upstream account state",
      );
    }
    const statesById = new Map(directory?.items.map((item) => [item.id, item.state]));
    const items = localItems.map(
      ({
        pendingName: _pendingName,
        pendingState: _pendingState,
        expectedState: _expectedState,
        ...item
      }) => {
        const summary = balancesById.get(item.id);
        const gatewayState = summary?.state ?? statesById.get(item.id);
        return {
          ...item,
          console_state: item.state,
          ...(gatewayState ? { state: gatewayState, gateway_state: gatewayState } : {}),
          ...(summary ? { balances: summary.balances.map(formatSupplierBalance) } : {}),
        };
      },
    );
    const filtered = filterByState ? items.filter((item) => item.state === state) : items;
    const paged = filterByState ? filtered.slice(offset, offset + limit) : filtered;
    const accounting = paged.length
      ? await deps.gateway.ext
          .listSupplierAccountingSummaries(paged.map(({ id }) => id))
          .catch(() => null)
      : null;
    const byAccount = new Map(
      accounting?.items.map(({ account_id, ...summary }) => [account_id, summary]),
    );
    return c.json({
      items: paged.map((item) => ({ ...item, accounting: byAccount.get(item.id) })),
      total: filterByState ? filtered.length : Number(countRows[0]?.total ?? 0),
      limit,
      offset,
      catalogStale: c.get("catalogStale"),
      gateway_state_available: balanceFetchOk || directory !== null,
    });
  });

  app.post("/upstream-accounts", async (c) => {
    const actor = c.get("user");
    const body = await parseJsonBody(c, createUpstreamAccountSchema);
    const id = crypto.randomUUID();
    await deps.orm.insert(upstreamAccounts).values({
      id,
      name: body.name,
      pendingName: body.name,
      state: body.state,
      pendingState: body.state,
      syncStatus: "PENDING",
    });
    try {
      const {
        pendingName: _pendingName,
        pendingState: _pendingState,
        expectedState: _expectedState,
        ...synced
      } = await deps.sync.catalog.syncUpstreamAccount(id);
      await recordAuditLog(deps.orm, {
        actor,
        action: "admin.upstream_account.create",
        targetType: "upstream_account",
        targetId: id,
      });
      return c.json(synced, 201);
    } catch (err) {
      if (err instanceof GatewayError && err.status >= 400 && err.status < 500) {
        await deps.orm.delete(upstreamAccounts).where(eq(upstreamAccounts.id, id));
      }
      throw err;
    }
  });

  app.patch("/upstream-accounts/:id", async (c) => {
    const actor = c.get("user");
    const id = parseUuid(c.req.param("id"), "id");
    const body = await parseJsonBody(c, updateUpstreamAccountSchema);
    const {
      pendingName: _pendingName,
      pendingState: _pendingState,
      expectedState: _expectedState,
      ...account
    } = await deps.sync.catalog.updateUpstreamAccount(id, body);
    await recordAuditLog(deps.orm, {
      actor,
      action: "admin.upstream_account.update",
      targetType: "upstream_account",
      targetId: id,
      metadata: {
        ...(body.state ? { state: body.state } : {}),
        ...(body.expected_state ? { expected_state: body.expected_state } : {}),
      },
    });
    return c.json(account);
  });

  app.post("/upstream-accounts/:id/recharges", async (c) => {
    const actor = c.get("user");
    const id = parseUuid(c.req.param("id"), "id");
    const body = await parseJsonBody(c, rechargeSupplierSchema);
    const amountAtoms = resolveAtomsAmount(body.amount_atoms, body.amount_decimal, {
      field: "amount",
      allowNegative: false,
      allowZero: false,
    });
    await deps.sync.catalog.syncUpstreamAccount(id);
    const res = await deps.gateway.rechargeSupplier(id, {
      currency: body.currency,
      external_ref: body.external_ref,
      amount_atoms: amountAtoms,
      ...(body.reason ? { reason: body.reason } : {}),
    });
    await recordAuditLog(deps.orm, {
      actor,
      action: "admin.upstream_account.recharge",
      targetType: "upstream_account",
      targetId: id,
      metadata: {
        currency: body.currency,
        amount_atoms: amountAtoms,
        external_ref: body.external_ref,
      },
    });
    return c.json({
      ...res,
      scale: AMOUNT_DECIMALS,
      total_balance_decimal: safeFormatAtoms(res.total_balance_atoms),
    });
  });

  app.post("/upstream-accounts/:id/adjustments", async (c) => {
    const actor = c.get("user");
    const id = parseUuid(c.req.param("id"), "id");
    const body = await parseJsonBody(c, adjustSupplierSchema);
    const deltaAtoms = resolveAtomsAmount(body.delta_atoms, body.delta_decimal, {
      field: "delta",
      allowNegative: true,
      allowZero: false,
    });
    const res = await deps.sync.catalog.adjustSupplierBalance(id, {
      currency: body.currency,
      external_ref: body.external_ref,
      delta_atoms: deltaAtoms,
      ...(body.allow_negative !== undefined ? { allow_negative: body.allow_negative } : {}),
      reason: body.reason,
    });
    await recordAuditLog(deps.orm, {
      actor,
      action: "admin.upstream_account.adjustment",
      targetType: "upstream_account",
      targetId: id,
      metadata: {
        currency: body.currency,
        delta_atoms: deltaAtoms,
        allow_negative: Boolean(body.allow_negative),
        account_state: res.account_state,
        external_ref: body.external_ref,
        reason: body.reason,
      },
    });
    return c.json({
      ...res,
      scale: AMOUNT_DECIMALS,
      delta_decimal: safeFormatAtoms(res.delta_atoms),
      total_balance_decimal: safeFormatAtoms(res.total_balance_atoms),
      reserved_decimal: safeFormatAtoms(res.reserved_atoms),
    });
  });

  app.get("/upstream-accounts/:id/balance", async (c) => {
    const id = parseUuid(c.req.param("id"), "id");
    const currency = c.req.query("currency") ?? "USD";
    const bal = await deps.gateway.getSupplierBalance(id, currency);
    return c.json(formatSupplierBalance({ ...bal, currency }));
  });

  app.get("/upstream-accounts/:id/balances", async (c) => {
    const id = parseUuid(c.req.param("id"), "id");
    const { items } = await deps.gateway.listSupplierBalances([id]);
    const account = items[0];
    if (!account) throw new GatewayError(404, "not_found", "Upstream account not found");
    return c.json({ items: account.balances.map(formatSupplierBalance) });
  });

  app.get("/upstream-accounts/:id/provider-balance", async (c) => {
    const id = parseUuid(c.req.param("id"), "id");
    const channelId = parseUuid(c.req.query("channel_id"), "channel_id");
    const {
      config_revision: _configRevision,
      connection_revision: _connectionRevision,
      ...balance
    } = await deps.gateway.ext.getProviderBalance(id, channelId, c.req.raw.signal);
    return c.json(balance);
  });

  app.get("/upstream-accounts/:id/accounting-connections", async (c) =>
    c.json(await deps.gateway.ext.listSupplierAccounting(parseUuid(c.req.param("id"), "id"))),
  );

  app.get("/upstream-accounts/:id/accounting-connections/:source/review", async (c) => {
    const account = parseUuid(c.req.param("id"), "id");
    const source = supplierAccountingId.safeParse(c.req.param("source"));
    const offset = supplierReceiptReviewOffset.safeParse(c.req.query("offset"));
    const status = supplierReceiptReviewStatus.safeParse(c.req.query("status"));
    if (!source.success || !offset.success || !status.success) {
      throw new GatewayError(400, "validation_error", "Invalid receipt review query");
    }
    return c.json(
      await deps.gateway.ext.listSupplierReceiptReview(
        account,
        source.data,
        offset.data,
        status.data,
      ),
    );
  });

  app.post("/upstream-accounts/:id/accounting-connections/:source/review", async (c) => {
    const account = parseUuid(c.req.param("id"), "id");
    const source = supplierAccountingId.safeParse(c.req.param("source"));
    if (!source.success)
      throw new GatewayError(400, "validation_error", "Invalid accounting source");
    const body = await parseJsonBody(c, supplierReceiptDecisionSchema);
    return c.json(
      await deps.gateway.ext.decideSupplierReceipt(account, source.data, body, c.get("user").id),
    );
  });

  app.post("/upstream-accounts/:id/accounting-connections/:source/import", async (c) => {
    const account = parseUuid(c.req.param("id"), "id");
    const source = supplierAccountingId.safeParse(c.req.param("source"));
    if (!source.success)
      throw new GatewayError(400, "validation_error", "Invalid accounting source");
    const body = await parseJsonBody(c, supplierReceiptImportSchema);
    const result = await deps.gateway.ext.importSupplierReceipts(account, source.data, body);
    await recordAuditLog(deps.orm, {
      actor: c.get("user"),
      action: "admin.supplier_accounting.import",
      targetType: "upstream_account",
      targetId: account,
      metadata: { connection_id: source.data, revision: body.revision, rows: body.items.length },
    });
    return c.json(result);
  });

  app.post("/upstream-accounts/:id/accounting-connections/:source/test", async (c) => {
    const account = parseUuid(c.req.param("id"), "id");
    const source = supplierAccountingId.safeParse(c.req.param("source"));
    const { configuration, test_request_id, sample } = await parseJsonBody(
      c,
      supplierAccountingPreflightSchema,
    );
    if (!source.success || configuration.account_id !== account)
      throw new GatewayError(400, "validation_error", "Invalid accounting connection scope");
    const { webhook } = configuration;
    const webhook_check = webhook
      ? previewSupplierWebhook(
          webhook,
          deps.config.readSupplierWebhookSecret?.(webhook.credential, source.data),
          sample,
        )
      : undefined;
    const checks = await deps.gateway.ext.testSupplierAccounting(
      { configuration, test_request_id },
      c.req.raw.signal,
    );
    return c.json({ ...checks, webhook_check });
  });

  app.put("/upstream-accounts/:id/accounting-connections/:connection", async (c) => {
    const accountId = parseUuid(c.req.param("id"), "id");
    const connection = supplierAccountingId.safeParse(c.req.param("connection"));
    const body = await parseJsonBody(c, supplierAccountingWriteSchema);
    if (!connection.success || body.account_id !== accountId) {
      throw new GatewayError(400, "validation_error", "Invalid accounting connection scope");
    }
    const result = await deps.gateway.ext.publishSupplierAccounting(connection.data, body);
    await recordAuditLog(deps.orm, {
      actor: c.get("user"),
      action: "admin.supplier_accounting.publish",
      targetType: "upstream_account",
      targetId: accountId,
      metadata: { connection_id: result.id, revision: result.revision },
    });
    return c.json(result);
  });

  app.get("/channels", async (c) => {
    const { limit, offset } = parseLimitOffset(c, 100, 200);
    const search = c.req.query("search")?.trim();
    const accountId = c.req.query("account_id")?.trim();
    if (c.req.query("kind") !== undefined)
      throw new GatewayError(400, "validation_error", "Use adapter_version_id to filter channels");
    const adapterVersionId = c.req.query("adapter_version_id")?.trim();
    const rawState = c.req.query("state");
    const state = channelStateSchema.safeParse(rawState);
    if (c.req.query("enabled") !== undefined || (rawState !== undefined && !state.success))
      throw new GatewayError(400, "validation_error", "Use state to filter channels");
    const conds: DrizzleSQL[] = [];
    if (search) {
      conds.push(or(ilike(channels.name, `%${search}%`), ilike(channels.baseUrl, `%${search}%`))!);
    }
    if (accountId) conds.push(eq(channels.accountId, parseUuid(accountId, "account_id")));
    if (adapterVersionId)
      conds.push(eq(channels.adapterVersionId, parseUuid(adapterVersionId, "adapter_version_id")));
    if (state.success) conds.push(eq(channels.state, state.data));
    const where = conds.length > 0 ? and(...conds) : undefined;
    if (deps.config.outboxPullIntervalMs === 0) {
      await deps.gateway
        .readChannelBindingSnapshot()
        .then((snapshot) => deps.sync.refreshChannelBindingSnapshots(snapshot?.items))
        .catch(() => undefined);
    }
    const [items, countRows] = await Promise.all([
      deps.orm
        .select({
          ...getTableColumns(channels),
          account_name: sql<
            string | null
          >`(SELECT ua.name FROM public.upstream_accounts ua WHERE ua.id = "channels"."account_id")`,
          route_count: sql<number>`(SELECT count(*)::int FROM public.routes r WHERE r.channel_id = "channels"."id")`,
        })
        .from(channels)
        .where(where)
        .orderBy(desc(channels.createdAt), channels.id)
        .limit(limit)
        .offset(offset),
      deps.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(channels)
        .where(where),
    ]);
    return c.json({
      items,
      total: Number(countRows[0]?.total ?? 0),
      limit,
      offset,
      catalogStale: c.get("catalogStale"),
    });
  });

  app.get("/channels/health", async (c) => {
    return c.json(await deps.gateway.getChannelHealth());
  });

  app.post("/channels", async (c) => {
    const actor = c.get("user");
    const body = await parseJsonBody(c, createChannelSchema);
    const id = crypto.randomUUID();
    const keyHint = maskSecret(body.api_key);
    await deps.orm.insert(channels).values({
      id,
      accountId: body.account_id,
      name: body.name,
      adapterVersionId: body.adapter_version_id,
      baseUrl: body.base_url,
      secretSyncPending: true,
      rpm: body.rpm,
      concurrency: body.concurrency,
      routingPolicy: body.routing_policy,
      adapterConfig: body.adapter_config,
      syncStatus: "PENDING",
    });
    try {
      const synced = await deps.sync.catalog.syncChannel(id, body.api_key);
      await recordAuditLog(deps.orm, {
        actor,
        action: "admin.channel.create",
        targetType: "channel",
        targetId: id,
        metadata: {
          name: body.name,
          adapter_version_id: body.adapter_version_id,
          key_hint: keyHint,
        },
      });
      return c.json(synced, 201);
    } catch (err) {
      if (err instanceof GatewayError && err.status >= 400 && err.status < 500) {
        await deps.orm.delete(channels).where(eq(channels.id, id));
      }
      throw err;
    }
  });

  app.patch("/channels/:id", async (c) => {
    const actor = c.get("user");
    const id = parseUuid(c.req.param("id"), "id");
    const body = await parseJsonBody(c, updateChannelSchema);
    const synced = await deps.sync.catalog.updateChannel(
      id,
      {
        ...(body.account_id !== undefined ? { accountId: body.account_id } : {}),
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.base_url !== undefined ? { baseUrl: body.base_url } : {}),
        ...(body.rpm !== undefined ? { rpm: body.rpm } : {}),
        ...(body.concurrency !== undefined ? { concurrency: body.concurrency } : {}),
        ...(body.state !== undefined ? { pendingState: body.state } : {}),
        ...(body.routing_policy !== undefined ? { routingPolicy: body.routing_policy } : {}),
        ...(body.adapter_config !== undefined ? { adapterConfig: body.adapter_config } : {}),
      },
      body.api_key,
      body.expected_connection_revision,
    );
    await recordAuditLog(deps.orm, {
      actor,
      action: "admin.channel.update",
      targetType: "channel",
      targetId: id,
      metadata: { rotated_secret: body.api_key !== undefined },
    });
    return c.json(synced);
  });
}
