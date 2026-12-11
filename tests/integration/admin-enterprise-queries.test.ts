import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createLedgerQueries } from "@gateway/ledger";
import { createConsoleTestHarness } from "./helpers/console-harness.ts";

let h: Awaited<ReturnType<typeof createConsoleTestHarness>>;
let adminAccess: string;
let adminUserId: string;
let adminEmail: string;

beforeAll(async () => {
  h = await createConsoleTestHarness({
    enableWorker: false,
    consoleConfigOverrides: { pointsCheckoutUrl: "https://checkout.example.test/points" },
  });
  const boot = await h.bootstrapAdmin();
  adminAccess = boot.accessToken;
  adminUserId = boot.user.id;
  adminEmail = boot.user.email;
});

afterAll(async () => {
  await h?.close();
});

test("API-01, API-06, API-07, API-08: reconciliation lists, catalog search/counts, sync/pending, and overview action-items", async () => {
  const unauthOverview = await h.adminApi("GET", "/admin/v1/overview/action-items");
  expect(unauthOverview.status).toBe(401);
  const unauthReleases = await h.adminApi("GET", "/admin/v1/releases");
  expect(unauthReleases.status).toBe(401);

  const user = await h.registerUser("enterprise-query-owner@example.test");
  const org = await h.seedLegacyOrganization(user.accessToken, {
    name: "Acme Query Org",
    slug: "acme-query-org",
  });
  const accountId = org.data.default_billing_account_id;

  const createdKey = await h.clientApi<{ id: string }>(
    "POST",
    `/api/v1/billing-accounts/${accountId}/api-keys`,
    user.accessToken,
    { name: "Primary Key" },
  );
  expect(createdKey.status).toBe(201);

  const upstreamRes = await h.adminApi<{ id: string }>(
    "POST",
    "/admin/v1/upstream-accounts",
    adminAccess,
    { name: "Upstream Alpha", state: "ACTIVE" },
  );
  expect(upstreamRes.status).toBe(201);
  const upstreamId = upstreamRes.data.id;

  const channelRes = await h.createActiveChannel<{ id: string }>(adminAccess, {
    account_id: upstreamId,
    name: "Channel Alpha",
    adapter_version_id: builtinAdapterVersionId("openai"),
    base_url: h.mockUrl,
    api_key: "sk-upstream-alpha",
  });
  expect(channelRes.status).toBe(201);
  const channelId = channelRes.data.id;

  const customerTpl = await h.adminApi<{ id: string; currentPriceVersionId: string }>(
    "POST",
    "/admin/v1/pricing-templates",
    adminAccess,
    {
      name: "Customer USD Standard",
      side: "CUSTOMER",
      currency: "USD",
      rates: {
        input_tokens: { numerator: "1000000000000", denominator: "1" },
        output_tokens: { numerator: "2000000000000", denominator: "1" },
      },
    },
  );
  expect(customerTpl.status).toBe(201);

  const supplierTpl = await h.adminApi<{ id: string; currentPriceVersionId: string }>(
    "POST",
    "/admin/v1/pricing-templates",
    adminAccess,
    {
      name: "Supplier USD Cost",
      side: "SUPPLIER",
      currency: "USD",
      rates: {
        input_tokens: { numerator: "500000000000", denominator: "1" },
        output_tokens: { numerator: "1000000000000", denominator: "1" },
      },
    },
  );
  expect(supplierTpl.status).toBe(201);

  const modelRes = await h.adminApi("POST", "/admin/v1/models", adminAccess, {
    name: "alpha-gpt",
    display_name: "Alpha GPT",
    provider_brand: "AlphaAI",
    operations: ["chat"],
    market_price_version_id: customerTpl.data.currentPriceVersionId,
    is_public: true,
    enabled: true,
  });
  expect(modelRes.status).toBe(201);

  const routeRes = await h.adminApi<{ id: string }>("POST", "/admin/v1/routes", adminAccess, {
    model_name: "alpha-gpt",
    channel_id: channelId,
    upstream_model: "gpt-4o-alpha",
    operation_allowlist: ["chat"],
    billing_template_id: customerTpl.data.id,
    cost_template_id: supplierTpl.data.id,
    enabled: true,
  });
  expect(routeRes.status).toBe(201);

  const routeRes2 = await h.adminApi<{ id: string }>("POST", "/admin/v1/routes", adminAccess, {
    model_name: "alpha-gpt",
    channel_id: channelId,
    upstream_model: "gpt-4o-alpha-backup",
    operation_allowlist: ["chat"],
    billing_template_id: customerTpl.data.id,
    cost_template_id: supplierTpl.data.id,
    enabled: true,
  });
  expect(routeRes2.status).toBe(201);

  const putBudget = await h.adminApi(
    "PUT",
    "/admin/v1/finance/reconciliation/budgets/USD",
    adminAccess,
    { limit_decimal: "50" },
  );
  expect(putBudget.status).toBe(200);

  const putScopedPolicy = await h.adminApi(
    "PUT",
    "/admin/v1/finance/reconciliation/policies",
    adminAccess,
    {
      billing_account_id: accountId,
      channel_id: channelId,
      supplier_currency: "USD",
      enabled: true,
      include_historical: false,
      age_seconds: 120,
      max_customer_decimal: "5",
      limit_decimal: "20",
    },
  );
  expect(putScopedPolicy.status).toBe(200);

  const putGlobalPolicy = await h.adminApi(
    "PUT",
    "/admin/v1/finance/reconciliation/policies",
    adminAccess,
    {
      billing_account_id: null,
      channel_id: channelId,
      supplier_currency: "USD",
      enabled: false,
      include_historical: true,
      age_seconds: 300,
      max_customer_decimal: "3",
      limit_decimal: "10",
    },
  );
  expect(putGlobalPolicy.status).toBe(200);

  const budgets = await h.adminApi<{
    items: { currency: string; limit_decimal: string; used_decimal: string }[];
  }>("GET", "/admin/v1/finance/reconciliation/budgets", adminAccess);
  expect(budgets.status).toBe(200);
  expect(budgets.data.items).toContainEqual(
    expect.objectContaining({
      currency: "USD",
      limit_decimal: "50.000000000000000000",
      used_decimal: "0.000000000000000000",
    }),
  );

  const policies = await h.adminApi<{
    items: {
      billing_account_id: string | null;
      billing_account_name: string | null;
      channel_id: string;
      channel_name: string | null;
      enabled: boolean;
      limit_decimal: string;
    }[];
  }>("GET", "/admin/v1/finance/reconciliation/policies", adminAccess);
  expect(policies.status).toBe(200);
  expect(policies.data.items).toHaveLength(2);
  expect(policies.data.items[0]).toMatchObject({
    billing_account_id: accountId,
    billing_account_name: "Acme Query Org",
    channel_id: channelId,
    channel_name: "Channel Alpha",
    enabled: true,
    limit_decimal: "20.000000000000000000",
  });
  expect(policies.data.items[1]).toMatchObject({
    billing_account_id: null,
    billing_account_name: null,
    channel_id: channelId,
    channel_name: "Channel Alpha",
    enabled: false,
    limit_decimal: "10.000000000000000000",
  });

  const usersList = await h.adminApi<{
    items: {
      email: string;
      org_count: number;
      billing_account_count: number;
      last_login_at: string | null;
    }[];
    total: number;
  }>("GET", "/admin/v1/users?search=enterprise-query-owner&is_platform_admin=false", adminAccess);
  expect(usersList.status).toBe(200);
  expect(usersList.data.total).toBe(1);
  expect(usersList.data.items[0]).toMatchObject({
    email: "enterprise-query-owner@example.test",
    org_count: 2,
    billing_account_count: 2,
  });
  expect(usersList.data.items[0]?.last_login_at).toBeTruthy();

  const upstreamsList = await h.adminApi<{
    items: { id: string; channel_count: number }[];
    total: number;
  }>("GET", "/admin/v1/upstream-accounts?search=Alpha&state=ACTIVE", adminAccess);
  expect(upstreamsList.status).toBe(200);
  expect(upstreamsList.data.total).toBe(1);
  expect(upstreamsList.data.items[0]).toMatchObject({ id: upstreamId, channel_count: 1 });

  const channelsList = await h.adminApi<{
    items: { id: string; account_name: string; route_count: number }[];
    total: number;
  }>(
    "GET",
    `/admin/v1/channels?search=Alpha&account_id=${upstreamId}&adapter_version_id=${builtinAdapterVersionId("openai")}&state=ACTIVE`,
    adminAccess,
  );
  expect(channelsList.status).toBe(200);
  expect(channelsList.data.total).toBe(1);
  expect(channelsList.data.items[0]).toMatchObject({
    id: channelId,
    account_name: "Upstream Alpha",
    route_count: 2,
  });

  const modelsList = await h.adminApi<{
    items: { name: string; marketPriceTemplateName: string | null }[];
    total: number;
  }>("GET", "/admin/v1/models?search=Alpha&brand=AlphaAI&is_public=true&enabled=true", adminAccess);
  expect(modelsList.status).toBe(200);
  expect(modelsList.data.total).toBe(1);
  expect(modelsList.data.items[0]).toMatchObject({
    name: "alpha-gpt",
    marketPriceTemplateName: "Customer USD Standard",
  });

  const routesList = await h.adminApi<{
    items: {
      id: string;
      channelName: string | null;
      billingTemplateName: string | null;
      costTemplateName: string | null;
    }[];
    total: number;
  }>("GET", `/admin/v1/routes?model_name=alpha-gpt&channel_id=${channelId}`, adminAccess);
  expect(routesList.status).toBe(200);
  expect(routesList.data.total).toBe(2);
  expect(routesList.data.items).toContainEqual(
    expect.objectContaining({
      id: routeRes.data.id,
      channelName: "Channel Alpha",
      billingTemplateName: "Customer USD Standard",
      costTemplateName: "Supplier USD Cost",
    }),
  );

  const templatesList = await h.adminApi<{
    items: { id: string; boundRouteCount: number }[];
    total: number;
  }>("GET", "/admin/v1/pricing-templates?search=Customer&side=CUSTOMER&currency=USD", adminAccess);
  expect(templatesList.status).toBe(200);
  expect(templatesList.data.total).toBe(1);
  expect(templatesList.data.items[0]).toMatchObject({
    id: customerTpl.data.id,
    boundRouteCount: 2,
  });

  const keysList = await h.adminApi<{
    items: { id: string; org_name: string }[];
    total: number;
  }>("GET", `/admin/v1/api-keys?billing_account_id=${accountId}`, adminAccess);
  expect(keysList.status).toBe(200);
  expect(keysList.data.total).toBe(1);
  expect(keysList.data.items[0]).toMatchObject({
    id: createdKey.data.id,
    org_name: "Acme Query Org",
  });

  const appSubmit = await h.clientApi("POST", "/api/v1/enterprise-applications", user.accessToken, {
    id: crypto.randomUUID(),
    name: "Pending Enterprise Corp",
    billing_currency: "USD",
    purpose: "Production gateway access",
  });
  expect(appSubmit.status).toBe(201);

  await h.conDb`
    UPDATE public.channels
    SET sync_status = 'FAILED', last_sync_error = 'gateway timeout'
    WHERE id = ${channelId}
  `;
  const pendingSync = await h.adminApi<{
    items: {
      entity_type: string;
      entity_id: string;
      sync_status: string;
      last_sync_error: string | null;
    }[];
    failed_count: number;
    pending_count: number;
    total: number;
  }>("GET", "/admin/v1/sync/pending", adminAccess);
  expect(pendingSync.status).toBe(200);
  expect(pendingSync.data.failed_count).toBeGreaterThanOrEqual(1);
  expect(pendingSync.data.items[0]).toMatchObject({
    entity_type: "channel",
    entity_id: channelId,
    sync_status: "FAILED",
    last_sync_error: "gateway timeout",
  });

  const actionItems = await h.adminApi<{
    pending_enterprise_apps: number;
    point_orders_attention: number;
    reconciliation_pending: number | null;
    sync_failures: number;
  }>("GET", "/admin/v1/overview/action-items", adminAccess);
  expect(actionItems.status).toBe(200);
  expect(actionItems.data.pending_enterprise_apps).toBeGreaterThanOrEqual(1);
  expect(actionItems.data.sync_failures).toBeGreaterThanOrEqual(1);
  expect(actionItems.data.reconciliation_pending).toBe(0);

  await h.conDb`
    UPDATE public.channels
    SET sync_status = 'SYNCED', last_sync_error = NULL
    WHERE id = ${channelId}
  `;
});

test("API-02, API-03, API-04: audit log filters, release history, and billing-account wallet filters", async () => {
  const user = await h.registerUser("wallet-filter-owner@example.test");
  const org = await h.seedLegacyOrganization(user.accessToken, {
    name: "Wallet Filter Org",
    slug: "wallet-filter-org",
  });
  const accountId = org.data.default_billing_account_id;

  const topup = await h.adminApi(
    "POST",
    `/admin/v1/finance/billing-accounts/${accountId}/topups`,
    adminAccess,
    { external_ref: "topup-filter-1", amount_decimal: "25", reason: "seed balance" },
  );
  expect(topup.status).toBe(200);

  const freeze = await h.adminApi(
    "POST",
    `/admin/v1/finance/billing-accounts/${accountId}/freeze`,
    adminAccess,
    { frozen: true, reason: "manual compliance freeze" },
  );
  expect(freeze.status).toBe(200);

  const frozenAccounts = await h.adminApi<{
    items: {
      id: string;
      org_name: string;
      wallet: {
        available_atoms: string;
        manual_frozen: boolean;
        freeze_reason: string | null;
      } | null;
    }[];
    total: number;
    wallet_summary_available: boolean;
  }>(
    "GET",
    "/admin/v1/billing-accounts?search=Wallet%20Filter&currency=USD&frozen=true&has_debt=false",
    adminAccess,
  );
  expect(frozenAccounts.status).toBe(200);
  expect(frozenAccounts.data.wallet_summary_available).toBe(true);
  expect(frozenAccounts.data.total).toBe(1);
  expect(frozenAccounts.data.items[0]).toMatchObject({
    id: accountId,
    org_name: "Wallet Filter Org",
    wallet: {
      available_atoms: "25000000000000000000",
      manual_frozen: true,
      freeze_reason: "MANUAL",
    },
  });

  const unfrozenMatch = await h.adminApi<{ items: unknown[]; total: number }>(
    "GET",
    "/admin/v1/billing-accounts?search=Wallet%20Filter&frozen=false",
    adminAccess,
  );
  expect(unfrozenMatch.status).toBe(200);
  expect(unfrozenMatch.data.total).toBe(0);

  const nowIso = new Date().toISOString();
  const auditByAction = await h.adminApi<{
    items: { action: string; targetId: string }[];
    total: number;
  }>(
    "GET",
    `/admin/v1/audit-logs?actor=${encodeURIComponent(adminEmail)}&action=wallet_freeze&target_type=billing_account&target_id=${accountId}&to=${encodeURIComponent(nowIso)}`,
    adminAccess,
  );
  expect(auditByAction.status).toBe(200);
  expect(auditByAction.data.total).toBe(1);
  expect(auditByAction.data.items[0]).toMatchObject({
    action: "admin.finance.wallet_freeze",
    targetId: accountId,
  });

  const auditByUuid = await h.adminApi<{ items: unknown[]; total: number }>(
    "GET",
    `/admin/v1/audit-logs?actor=${adminUserId}&action=wallet_freeze&target_id=${accountId}`,
    adminAccess,
  );
  expect(auditByUuid.status).toBe(200);
  expect(auditByUuid.data.total).toBe(1);

  const routing = await h.adminApi<{
    config_epoch: number;
    routes: { id: string; source_revision: number; priority: number; weight: number }[];
  }>("GET", "/admin/v1/models/alpha-gpt/routing", adminAccess);
  expect(routing.status).toBe(200);
  const firstRoute = routing.data.routes[0]!;
  const secondRoute = routing.data.routes[1]!;
  const releaseId = crypto.randomUUID();
  const publish = await h.adminApi(
    "POST",
    "/admin/v1/models/alpha-gpt/route-releases",
    adminAccess,
    {
      id: releaseId,
      expected_epoch: routing.data.config_epoch,
      targets: [
        {
          route_id: firstRoute.id,
          expected_revision: firstRoute.source_revision,
          priority: 0,
          weight: 80,
        },
        {
          route_id: secondRoute.id,
          expected_revision: secondRoute.source_revision,
          priority: 0,
          weight: 20,
        },
      ],
    },
  );
  expect(publish.status).toBe(200);

  const releases = await h.adminApi<{
    items: {
      id: string;
      kind: string;
      model_name: string | null;
      config_epoch: number;
      ack_summary: { expected_count: number; applied_count: number };
    }[];
    total: number;
    local_applied_epoch: number;
  }>("GET", "/admin/v1/releases?kind=ROUTE&model_name=alpha-gpt", adminAccess);
  expect(releases.status).toBe(200);
  expect(releases.data.total).toBe(1);
  expect(releases.data.items[0]).toMatchObject({
    id: releaseId,
    kind: "ROUTE",
    model_name: "alpha-gpt",
  });
  expect(releases.data.local_applied_epoch).toBeGreaterThanOrEqual(
    releases.data.items[0]!.config_epoch,
  );
});

test("API-05: point orders search, date range, total, and customer metadata enrichment", async () => {
  const buyer = await h.registerUser("points-buyer@example.test");
  const [buyerOrg] = await h.conDb<{ id: string }[]>`
    SELECT id::text AS id FROM public.organizations WHERE owner_user_id = ${buyer.user.id} LIMIT 1
  `;
  const pointsAccountId = await h.seedLegacyBillingAccount(buyerOrg!.id, "Buyer Points Account");
  await h.conDb`
    UPDATE public.billing_accounts SET currency = 'POINTS' WHERE id = ${pointsAccountId}
  `;

  const anchorRes = await h.adminApi("POST", "/admin/v1/finance/point-anchors", adminAccess, {
    id: crypto.randomUUID(),
    base_currency: "USD",
    points_numerator: "100",
    points_denominator: "1",
  });
  expect([200, 201]).toContain(anchorRes.status);

  const packageId = crypto.randomUUID();
  const pkgRes = await h.adminApi("PUT", "/admin/v1/finance/point-packages", adminAccess, {
    id: packageId,
    name: "Starter Points Pack",
    payment_currency: "USD",
    amount_mode: "FIXED",
    payment_minor: "1000",
    bonus_points_atoms: "0",
    bonus_valid_days: null,
    enabled: true,
  });
  expect(pkgRes.status).toBe(200);

  const orderId = crypto.randomUUID();
  const createOrder = await h.clientApi(
    "POST",
    `/api/v1/billing-accounts/${pointsAccountId}/point-orders`,
    buyer.accessToken,
    { id: orderId, package_id: packageId },
  );
  expect(createOrder.status).toBe(201);

  const confirm = await h.adminApi(
    "POST",
    `/admin/v1/finance/point-orders/${orderId}/payment`,
    adminAccess,
    {
      payment_ref: "stripe:pi_search_target_001",
      payment_currency: "USD",
      payment_minor: "1000",
      paid_at: new Date().toISOString(),
    },
  );
  expect([200, 202]).toContain(confirm.status);

  const byRef = await h.adminApi<{
    items: {
      id: string;
      billing_account_name: string | null;
      owner_email: string | null;
      payment_ref: string | null;
    }[];
    total: number;
  }>("GET", "/admin/v1/finance/point-orders?search=pi_search_target_001", adminAccess);
  expect(byRef.status).toBe(200);
  expect(byRef.data.total).toBe(1);
  expect(byRef.data.items[0]).toMatchObject({
    id: orderId,
    owner_email: "points-buyer@example.test",
    payment_ref: "stripe:pi_search_target_001",
  });
  expect(byRef.data.items[0]?.billing_account_name).toBeTruthy();

  const byEmail = await h.adminApi<{ items: { id: string }[]; total: number }>(
    "GET",
    "/admin/v1/finance/point-orders?search=points-buyer@example.test",
    adminAccess,
  );
  expect(byEmail.status).toBe(200);
  expect(byEmail.data.total).toBe(1);
  expect(byEmail.data.items[0]?.id).toBe(orderId);

  const futureFrom = new Date(Date.now() + 3_600_000).toISOString();
  const emptyWindow = await h.adminApi<{ items: unknown[]; total: number }>(
    "GET",
    `/admin/v1/finance/point-orders?from=${encodeURIComponent(futureFrom)}`,
    adminAccess,
  );
  expect(emptyWindow.status).toBe(200);
  expect(emptyWindow.data.total).toBe(0);
  expect(emptyWindow.data.items).toEqual([]);
});

test("API-09: cross-currency single charge conversion and per-currency Top-50 summary partitioning", async () => {
  const user = await h.registerUser("fx-charge-owner@example.test");
  const org = await h.seedLegacyOrganization(user.accessToken, {
    name: "FX Charge Org",
    slug: "fx-charge-org",
  });
  const cnyAcct = await h.seedLegacyBillingAccount(org.data.id, "CNY Account");
  await h.conDb`
    UPDATE public.billing_accounts SET currency = 'CNY' WHERE id = ${cnyAcct}
  `;
  const usdAcct = org.data.default_billing_account_id;

  const [cnyRow] = await h.conDb<{ gateway_billing_account_id: string }[]>`
    SELECT gateway_billing_account_id::text FROM public.billing_accounts WHERE id = ${cnyAcct}
  `;
  const [usdRow] = await h.conDb<{ gateway_billing_account_id: string }[]>`
    SELECT gateway_billing_account_id::text FROM public.billing_accounts WHERE id = ${usdAcct}
  `;
  const cnyGwAccount = cnyRow!.gateway_billing_account_id;
  const usdGwAccount = usdRow!.gateway_billing_account_id;

  const cnyWalletId = crypto.randomUUID();
  const usdWalletId = crypto.randomUUID();
  await h.gwDb`
    INSERT INTO public.billing_accounts (id, name, currency, rpm, tpm, concurrency)
    VALUES
      (${cnyGwAccount}, 'CNY Account', 'CNY', 6000, 10000000, 1000),
      (${usdGwAccount}, 'USD Account', 'USD', 6000, 10000000, 1000)
    ON CONFLICT (id) DO NOTHING
  `;
  await h.gwDb`
    INSERT INTO public.wallets (id, billing_account_id, currency)
    VALUES (${cnyWalletId}, ${cnyGwAccount}, 'CNY'), (${usdWalletId}, ${usdGwAccount}, 'USD')
    ON CONFLICT (billing_account_id, currency) DO NOTHING
  `;
  const [cnyWallet] = await h.gwDb<{ id: string }[]>`
    SELECT id::text FROM public.wallets WHERE billing_account_id = ${cnyGwAccount} AND currency = 'CNY'
  `;
  const [usdWallet] = await h.gwDb<{ id: string }[]>`
    SELECT id::text FROM public.wallets WHERE billing_account_id = ${usdGwAccount} AND currency = 'USD'
  `;

  const fxId = crypto.randomUUID();
  await h.gwDb`
    INSERT INTO public.fx_rate_versions (id, base_currency, quote_currency, rate_numerator, rate_denominator, effective_from, source_digest)
    VALUES (${fxId}, 'USD', 'CNY', 7, 1, now() - interval '1 hour', 'fx-test-digest')
  `;

  const requestId = crypto.randomUUID();
  const chargeId = crypto.randomUUID();
  const digest = "a".repeat(64);
  await h.gwDb`
    INSERT INTO public.billing_charges (
      id, request_id, billing_account_id, wallet_id, model, operation, currency,
      usage_digest, customer_atoms, funded_atoms, debt_atoms, refunded_atoms,
      supplier_currency, supplier_cost_atoms, outcome, pricing_snapshot
    ) VALUES (
      ${chargeId}, ${requestId}, ${cnyGwAccount}, ${cnyWallet!.id}, 'fx-test-model', 'chat', 'CNY',
      ${digest}, 10000, 10000, 0, 0,
      'USD', 1000, 'SETTLED', '{}'::jsonb
    )
  `;

  const chargesRes = await h.adminApi<{
    items: {
      id: string;
      currency: string;
      supplier_currency: string;
      converted_supplier_cost_atoms: string | null;
      converted_gross_margin_atoms: string | null;
      conversion_currency: string | null;
      gross_margin_atoms: string | null;
    }[];
  }>("GET", `/admin/v1/finance/charges?request_id=${requestId}`, adminAccess);
  expect(chargesRes.status).toBe(200);
  expect(chargesRes.data.items[0]).toMatchObject({
    id: chargeId,
    currency: "CNY",
    supplier_currency: "USD",
    converted_supplier_cost_atoms: "7000",
    converted_gross_margin_atoms: "3000",
    conversion_currency: "CNY",
    gross_margin_atoms: "3000",
  });

  const requestRes = await h.adminApi<{
    charge: {
      converted_supplier_cost_atoms: string | null;
      converted_gross_margin_atoms: string | null;
      conversion_currency: string | null;
      gross_margin_atoms: string | null;
    } | null;
  }>("GET", `/admin/v1/finance/requests/${requestId}`, adminAccess);
  expect(requestRes.status).toBe(200);
  expect(requestRes.data.charge).toMatchObject({
    converted_supplier_cost_atoms: "7000",
    converted_gross_margin_atoms: "3000",
    conversion_currency: "CNY",
    gross_margin_atoms: "3000",
  });

  for (let i = 0; i < 55; i++) {
    await h.gwDb`
      INSERT INTO public.billing_charges (
        id, request_id, billing_account_id, wallet_id, model, operation, currency,
        usage_digest, customer_atoms, funded_atoms, debt_atoms, refunded_atoms,
        supplier_currency, supplier_cost_atoms, outcome, pricing_snapshot
      ) VALUES (
        ${crypto.randomUUID()}, ${crypto.randomUUID()}, ${usdGwAccount}, ${usdWallet!.id},
        ${`usd-top-${String(i).padStart(2, "0")}`}, 'chat', 'USD',
        ${digest}, ${100_000 + i}, ${100_000 + i}, 0, 0,
        'USD', 1000, 'SETTLED', '{}'::jsonb
      )
    `;
  }
  for (let i = 0; i < 3; i++) {
    await h.gwDb`
      INSERT INTO public.billing_charges (
        id, request_id, billing_account_id, wallet_id, model, operation, currency,
        usage_digest, customer_atoms, funded_atoms, debt_atoms, refunded_atoms,
        supplier_currency, supplier_cost_atoms, outcome, pricing_snapshot
      ) VALUES (
        ${crypto.randomUUID()}, ${crypto.randomUUID()}, ${cnyGwAccount}, ${cnyWallet!.id},
        ${`cny-small-${i}`}, 'chat', 'CNY',
        ${digest}, ${50 + i}, ${50 + i}, 0, 0,
        'CNY', 10, 'SETTLED', '{}'::jsonb
      )
    `;
  }

  const summary = await createLedgerQueries(h.gwDb).getFinanceSummary({});
  const usdModels = summary.by_model.filter((row) => row.currency === "USD");
  const cnyModels = summary.by_model.filter((row) => row.currency === "CNY");
  expect(usdModels).toHaveLength(50);
  expect(cnyModels.map((row) => row.key)).toEqual(
    expect.arrayContaining(["fx-test-model", "cny-small-0", "cny-small-1", "cny-small-2"]),
  );
});
