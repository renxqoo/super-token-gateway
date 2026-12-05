import { expect, test } from "bun:test";
import { parseUsageMonitorPolicy } from "../../apps/console-api/src/usage-monitor/policy.ts";
import { waitFor } from "./adversarial-billing-fixture.ts";
import {
  h,
  eurBillingAccountId,
  adminAccess,
  customerAccess,
  usdBillingAccountId,
  createTeamBillingAccount,
} from "./console-billing-fixture.ts";
import { registerBillingFixture } from "./console-billing-fixture.ts";
import { registerAlertCases } from "./console-billing-alert-cases.ts";
import { registerOutboxPropertyCases } from "./console-outbox-cases.ts";
import { registerVideoTaskCases } from "./console-video-task-cases.ts";
import { registerManualVideoRefundCases } from "./console-video-refund-properties.ts";

const monitorWidth = 60_000;
const monitorWindow = Math.floor(Date.now() / monitorWidth) * monitorWidth;
const monitoredScope = {
  channel_id: crypto.randomUUID(),
  model: "monitor-isolation",
  operation: "chat",
  currency: "USD",
  max_output_tokens: "5",
};
registerBillingFixture({
  policy: parseUsageMonitorPolicy({
    effective_from: new Date(monitorWindow).toISOString(),
    window_ms: monitorWidth,
    initial_grace_ms: 1000,
    final_grace_ms: 5000,
    scopes: [monitoredScope],
  }),
  intervalMs: 0,
  notifications: false,
});

test("non-USD billingAccount finance defaults to billingAccount currency and rejects currency mismatch", async () => {
  const mismatch = await h.adminApi(
    "POST",
    `/admin/v1/finance/billing-accounts/${eurBillingAccountId}/topups`,
    adminAccess,
    { currency: "USD", external_ref: "eur-mismatch-1", amount_atoms: "5000" },
  );
  expect(mismatch.status).toBe(400);

  const topup = await h.adminApi(
    "POST",
    `/admin/v1/finance/billing-accounts/${eurBillingAccountId}/topups`,
    adminAccess,
    { external_ref: "eur-default-1", amount_atoms: "25000" },
  );
  expect(topup.status).toBe(200);

  const grant = await h.adminApi(
    "POST",
    `/admin/v1/finance/billing-accounts/${eurBillingAccountId}/grants`,
    adminAccess,
    { external_ref: "eur-grant-1", amount_atoms: "5000" },
  );
  expect(grant.status).toBe(200);

  const wallet = await h.clientApi<{ currency: string; available_atoms: string }>(
    "GET",
    `/api/v1/billing-accounts/${eurBillingAccountId}/wallet`,
    customerAccess,
  );
  expect(wallet.status).toBe(200);
  expect(wallet.data.currency).toBe("EUR");
  expect(wallet.data.available_atoms).toBe("30000");
});

test("marketplace pricing hides unsynced overrides, resolves raw Gateway exact prices, and matches real Gateway settlement", async () => {
  await h.adminApi(
    "POST",
    `/admin/v1/finance/billing-accounts/${usdBillingAccountId}/topups`,
    adminAccess,
    {
      external_ref: "usd-topup-1",
      amount_atoms: "50000",
    },
  );

  const keyRes = await h.clientApi<{ id: string; key: string }>(
    "POST",
    `/api/v1/billing-accounts/${usdBillingAccountId}/api-keys`,
    customerAccess,
    { name: "bill-key", spend_limit_atoms: "1600" },
  );
  expect(keyRes.status).toBe(201);

  h.setGatewayInterceptor(async (url, init, forward) => {
    if (init?.method === "PUT" && new URL(url).pathname === "/internal/v1/pricing-overrides") {
      return new Response("down", { status: 503 });
    }
    return forward();
  });
  const failedOvr = await h.adminApi("PUT", "/admin/v1/pricing-overrides", adminAccess, {
    billing_account_id: usdBillingAccountId,
    model_name: "bill-gpt",
    operation: "chat",
    override_kind: "MULTIPLIER",
    multiplier_numerator: "5",
    multiplier_denominator: "10",
  });
  h.setGatewayInterceptor(null);
  expect(failedOvr.status).toBe(503);

  const quoteBeforeSync = await h.clientApi<{
    pricing: { effective_rates: { input_tokens: { numerator: string; denominator: string } } };
  }>("GET", `/api/v1/models/bill-gpt?billing_account_id=${usdBillingAccountId}`, customerAccess);
  expect(quoteBeforeSync.status).toBe(200);
  expect(quoteBeforeSync.data.pricing.effective_rates.input_tokens).toEqual({
    numerator: "10",
    denominator: "1",
  });

  const multOvr = await h.adminApi("PUT", "/admin/v1/pricing-overrides", adminAccess, {
    billing_account_id: usdBillingAccountId,
    model_name: "bill-gpt",
    operation: "chat",
    override_kind: "MULTIPLIER",
    multiplier_numerator: "8",
    multiplier_denominator: "10",
  });
  expect(multOvr.status).toBe(200);

  const quoteMult = await h.clientApi<{
    pricing: {
      effective_rates: {
        input_tokens: { numerator: string; denominator: string };
        output_tokens: { numerator: string; denominator: string };
      };
    };
  }>("GET", `/api/v1/models/bill-gpt?billing_account_id=${usdBillingAccountId}`, customerAccess);
  expect(quoteMult.data.pricing.effective_rates.input_tokens).toEqual({
    numerator: "8",
    denominator: "1",
  });
  expect(quoteMult.data.pricing.effective_rates.output_tokens).toEqual({
    numerator: "16",
    denominator: "1",
  });

  h.setGatewayInterceptor(async (url, init, forward) => {
    if (init?.method === "PUT" && new URL(url).pathname === "/internal/v1/pricing-overrides") {
      return new Response("down", { status: 503 });
    }
    return forward();
  });
  try {
    const rejectedEdit = await h.adminApi("PUT", "/admin/v1/pricing-overrides", adminAccess, {
      billing_account_id: usdBillingAccountId,
      model_name: "bill-gpt",
      operation: "chat",
      override_kind: "MULTIPLIER",
      multiplier_numerator: "1",
      multiplier_denominator: "2",
    });
    expect(rejectedEdit.status).toBe(503);
  } finally {
    h.setGatewayInterceptor(null);
  }
  const effective = await h.clientApi<typeof quoteMult.data>(
    "GET",
    `/api/v1/models/bill-gpt?billing_account_id=${usdBillingAccountId}`,
    customerAccess,
  );
  expect(effective.data.pricing.effective_rates.input_tokens).toEqual({
    numerator: "8",
    denominator: "1",
  });

  const callChat = () =>
    fetch(`${h.gatewayPublicUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${keyRes.data.key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: "bill-gpt",
        messages: [{ role: "user", content: "billing match test" }],
        max_tokens: 50,
      }),
    });

  expect((await callChat()).status).toBe(200);
  const walletAfter1 = await h.clientApi<{ available_atoms: string }>(
    "GET",
    `/api/v1/billing-accounts/${usdBillingAccountId}/wallet`,
    customerAccess,
  );
  expect(walletAfter1.data.available_atoms).toBe("48400");

  expect((await callChat()).status).toBe(402);

  expect(
    (
      await h.clientApi(
        "POST",
        `/api/v1/billing-accounts/${usdBillingAccountId}/api-keys/${keyRes.data.id}/reset-spend`,
        customerAccess,
        { reason: "raise" },
      )
    ).status,
  ).toBe(200);

  const rawPrice = await h.gatewayInternalApi<{ id: string }>("POST", "/internal/v1/prices", {
    side: "CUSTOMER",
    currency: "USD",
    basis: "PROVIDER_USAGE",
    rates: {
      input_tokens: { numerator: "5", denominator: "1" },
      output_tokens: { numerator: "10", denominator: "1" },
    },
    ceilings: { input_tokens: "100", output_tokens: "50" },
  });
  expect(rawPrice.status).toBe(201);

  const exactOvr = await h.adminApi("PUT", "/admin/v1/pricing-overrides", adminAccess, {
    billing_account_id: usdBillingAccountId,
    model_name: "bill-gpt",
    operation: "chat",
    override_kind: "EXACT_PRICE",
    billing_price_id: rawPrice.data.id,
  });
  expect(exactOvr.status).toBe(200);

  const quoteExact = await h.clientApi<{
    pricing: {
      effective_rates: {
        input_tokens: { numerator: string; denominator: string };
        output_tokens: { numerator: string; denominator: string };
      };
    };
  }>("GET", `/api/v1/models/bill-gpt?billing_account_id=${usdBillingAccountId}`, customerAccess);
  expect(quoteExact.data.pricing.effective_rates.input_tokens).toEqual({
    numerator: "5",
    denominator: "1",
  });
  expect(quoteExact.data.pricing.effective_rates.output_tokens).toEqual({
    numerator: "10",
    denominator: "1",
  });

  expect((await callChat()).status).toBe(200);
  const walletAfter2 = await h.clientApi<{ available_atoms: string }>(
    "GET",
    `/api/v1/billing-accounts/${usdBillingAccountId}/wallet`,
    customerAccess,
  );
  expect(walletAfter2.data.available_atoms).toBe("47400");

  const videoKeyRes = await h.clientApi<{ id: string; key: string }>(
    "POST",
    `/api/v1/billing-accounts/${usdBillingAccountId}/api-keys`,
    customerAccess,
    { name: "bill-video-key" },
  );
  expect(videoKeyRes.status).toBe(201);

  const videoRes = await fetch(`${h.gatewayPublicUrl}/v1/videos`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${videoKeyRes.data.key}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ model: "bill-video", prompt: "sunrise" }),
  });
  expect(videoRes.status).toBe(200);

  const videoRequestId = videoRes.headers.get("x-request-id");
  expect(videoRequestId).toBeTruthy();
  const clientCharges = await h.clientApi<{ items: Record<string, unknown>[] }>(
    "GET",
    `/api/v1/billing-accounts/${usdBillingAccountId}/charges`,
    customerAccess,
  );
  expect(clientCharges.status).toBe(200);
  expect(clientCharges.data.items.length).toBeGreaterThanOrEqual(2);
  for (const ch of clientCharges.data.items) {
    expect(ch.supplier_cost_atoms).toBeUndefined();
    expect(ch.cost_version_id).toBeUndefined();
    expect(ch.channel_id).toBeUndefined();
  }

  const clientCharge = clientCharges.data.items.find(
    (charge) => charge.request_id === videoRequestId,
  );
  expect(clientCharge).toMatchObject({
    request_id: videoRequestId,
    billing_account_id: usdBillingAccountId,
    api_key_id: videoKeyRes.data.id,
    customer_atoms: "5000",
    customer_decimal: "0.000000000000005000",
  });
  const priceId = clientCharge?.billing_price_id;
  expect(typeof priceId).toBe("string");

  await h.gwDb`
    UPDATE public.billing_charges SET billing_price_id = NULL WHERE request_id = ${videoRequestId}::uuid
  `;
  try {
    const [customer, admin] = await Promise.all([
      h.clientApi<typeof clientCharges.data>(
        "GET",
        `/api/v1/billing-accounts/${usdBillingAccountId}/charges`,
        customerAccess,
      ),
      h.adminApi<{ charge: Record<string, unknown>; entries: Record<string, unknown>[] }>(
        "GET",
        `/admin/v1/finance/requests/${videoRequestId}`,
        adminAccess,
      ),
    ]);
    expect(customer.status).toBe(200);
    expect(admin.status).toBe(200);
    const customerCharge = customer.data.items.find(
      (charge) => charge.request_id === videoRequestId,
    );
    for (const charge of [customerCharge, admin.data.charge]) {
      expect(charge).toMatchObject({
        billing_account_id: usdBillingAccountId,
        request_id: videoRequestId,
        customer_atoms: "5000",
      });
      expect(charge).not.toHaveProperty("billing_price_id");
    }
    expect(
      admin.data.entries.some(
        (entry) => entry.request_id === videoRequestId && typeof entry.journal_id === "string",
      ),
    ).toBe(true);
  } finally {
    await h.gwDb`
      UPDATE public.billing_charges SET billing_price_id = ${priceId as string}::uuid
      WHERE request_id = ${videoRequestId}::uuid
    `;
  }

  const clientTasks = await h.clientApi<{ items: Record<string, unknown>[] }>(
    "GET",
    `/api/v1/billing-accounts/${usdBillingAccountId}/tasks`,
    customerAccess,
  );
  expect(clientTasks.status).toBe(200);
  expect(clientTasks.data.items.length).toBeGreaterThanOrEqual(1);
  expect(clientTasks.data.items.find((task) => task.request_id === videoRequestId)).toMatchObject({
    request_id: videoRequestId,
    billing_account_id: usdBillingAccountId,
    api_key_id: videoKeyRes.data.id,
    model: "bill-video",
    user_cancelled: false,
  });
  for (const task of clientTasks.data.items) {
    expect(task).not.toHaveProperty("channel_id");
    expect(task).not.toHaveProperty("provider_task_id");
    expect(task).not.toHaveProperty("upstream_task_id");
    expect(task).not.toHaveProperty("provider_plugin_id");
  }

  const [storedTask] = await h.gwDb`
    SELECT result_json::text AS result FROM public.async_tasks WHERE request_id = ${videoRequestId}::uuid
  `;
  expect(storedTask).toBeDefined();
  await h.gwDb`
    UPDATE public.async_tasks SET result_json = 'null'::jsonb WHERE request_id = ${videoRequestId}::uuid
  `;
  try {
    const restoredTasks = await h.clientApi<typeof clientTasks.data>(
      "GET",
      `/api/v1/billing-accounts/${usdBillingAccountId}/tasks`,
      customerAccess,
    );
    expect(restoredTasks.status).toBe(200);
    expect(
      restoredTasks.data.items.find((task) => task.request_id === videoRequestId),
    ).toMatchObject({
      result_json: {},
    });
  } finally {
    await h.gwDb`
      UPDATE public.async_tasks SET result_json = ${storedTask!.result}::jsonb
      WHERE request_id = ${videoRequestId}::uuid
    `;
  }

  const conservationOk = await h.adminApi<{ ok: boolean }>(
    "GET",
    "/admin/v1/finance/conservation",
    adminAccess,
  );
  expect(conservationOk.status).toBe(200);
  expect(conservationOk.data.ok).toBe(true);

  h.setGatewayInterceptor(async (url, _init, forward) => {
    if (new URL(url).pathname === "/internal/v1/audit/conservation") {
      return Response.json(
        { ok: false, open_holds: 3, wallet_imbalance_atoms: "42" },
        { status: 500 },
      );
    }
    return forward();
  });
  const conservationFail = await h.adminApi<{ ok: boolean; open_holds: number }>(
    "GET",
    "/admin/v1/finance/conservation",
    adminAccess,
  );
  h.setGatewayInterceptor(null);
  expect(conservationFail.status).toBe(500);
  expect(conservationFail.data.ok).toBe(false);
  expect(conservationFail.data.open_holds).toBe(3);
});

test("outbox push/pull, concurrent replay idempotency, refunds/adjustments, usage analytics, and async alert webhook delivery work end-to-end", async () => {
  const lowBalanceRule = await h.clientApi<{ id: string }>(
    "POST",
    `/api/v1/billing-accounts/${usdBillingAccountId}/alerts`,
    customerAccess,
    {
      kind: "LOW_BALANCE",
      threshold_atoms: "100000",
      webhook_url: h.webhookUrl,
    },
  );
  expect(lowBalanceRule.status).toBe(201);
  expect(lowBalanceRule.data).toMatchObject({ webhookConfigured: true });
  expect(lowBalanceRule.data).not.toHaveProperty("webhookUrl");

  const dailySpendRule = await h.clientApi<{ id: string }>(
    "POST",
    `/api/v1/billing-accounts/${usdBillingAccountId}/alerts`,
    customerAccess,
    {
      kind: "DAILY_SPEND",
      threshold_atoms: "2000",
      webhook_url: h.webhookUrl,
    },
  );
  expect(dailySpendRule.status).toBe(201);

  const badAuthPush = await h.adminApi("POST", "/internal/outbox/events", "wrong-token", {
    events: [],
  });
  expect(badAuthPush.status).toBe(401);

  const pulled = await h.consoleRuntime.pullOutboxOnce();
  expect(pulled.claimed).toBeGreaterThanOrEqual(2);
  expect(pulled.ingested).toBeGreaterThanOrEqual(2);
  expect(pulled.acked).toBe(true);

  const rawEvents = await h.gwDb<
    {
      seq: string;
      event_id: string;
      kind: string;
      request_id: string | null;
      billing_account_id: string | null;
      payload: Record<string, unknown>;
      created_at: Date;
    }[]
  >`
    SELECT
      seq::text AS seq,
      event_id::text AS event_id,
      kind,
      request_id::text AS request_id,
      billing_account_id::text AS billing_account_id,
      payload,
      created_at
    FROM public.outbox_events
    WHERE billing_account_id = ${usdBillingAccountId}::uuid
    ORDER BY seq ASC
  `;
  expect(rawEvents.length).toBeGreaterThanOrEqual(2);

  const replayBatch = rawEvents.map((e) => ({
    seq: e.seq,
    event_id: e.event_id,
    kind: e.kind,
    request_id: e.request_id,
    billing_account_id: e.billing_account_id,
    payload: e.payload,
    created_at: e.created_at.toISOString(),
  }));

  const [dup1, dup2] = await Promise.all([
    h.adminApi<{ ingested: number }>("POST", "/internal/outbox/events", h.outboxToken, {
      events: replayBatch,
    }),
    h.adminApi<{ ingested: number }>("POST", "/internal/outbox/events", h.outboxToken, {
      events: replayBatch,
    }),
  ]);
  expect(dup1.status).toBe(200);
  expect(dup2.status).toBe(200);
  expect(dup1.data.ingested).toBe(0);
  expect(dup2.data.ingested).toBe(0);

  const settledSummary = await h.clientApi<{
    request_count: number;
    customer_atoms: string;
    input_tokens: number;
    output_tokens: number;
  }>("GET", `/api/v1/billing-accounts/${usdBillingAccountId}/usage/summary`, customerAccess);
  expect(settledSummary.status).toBe(200);
  expect(settledSummary.data.request_count).toBe(3);
  expect(settledSummary.data.customer_atoms).toBe("7600");
  expect(settledSummary.data.input_tokens).toBe(200);
  expect(settledSummary.data.output_tokens).toBe(100);

  const refundEventId = crypto.randomUUID();
  const adjustEventId = crypto.randomUUID();
  const adjPush = await h.adminApi<{ ingested: number }>(
    "POST",
    "/internal/outbox/events",
    h.outboxToken,
    {
      events: [
        {
          event_id: refundEventId,
          kind: "billing.refunded",
          billing_account_id: usdBillingAccountId,
          payload: {
            billing_account_id: usdBillingAccountId,
            model: "bill-gpt",
            operation: "chat",
            currency: "USD",
            refunded_atoms: "300",
            delta_atoms: "-300",
          },
          created_at: new Date().toISOString(),
        },
        {
          event_id: adjustEventId,
          kind: "billing.adjusted",
          billing_account_id: usdBillingAccountId,
          payload: {
            billing_account_id: usdBillingAccountId,
            model: "bill-gpt",
            operation: "chat",
            currency: "USD",
            delta_atoms: "100",
          },
          created_at: new Date().toISOString(),
        },
      ],
    },
  );
  expect(adjPush.status).toBe(200);
  expect(adjPush.data.ingested).toBe(2);

  const summaryAfterAdj = await h.clientApi<{ request_count: number; customer_atoms: string }>(
    "GET",
    `/api/v1/billing-accounts/${usdBillingAccountId}/usage/summary`,
    customerAccess,
  );
  expect(summaryAfterAdj.data.request_count).toBe(3);
  expect(summaryAfterAdj.data.customer_atoms).toBe("7400");

  const byModel = await h.clientApi<{ items: { model: string; customer_atoms: string }[] }>(
    "GET",
    `/api/v1/billing-accounts/${usdBillingAccountId}/usage/by-model`,
    customerAccess,
  );
  expect(byModel.data.items.find((m) => m.model === "bill-gpt")?.customer_atoms).toBe("2400");
  expect(byModel.data.items.find((m) => m.model === "bill-video")?.customer_atoms).toBe("5000");

  const timeseries = await h.clientApi<{ items: unknown[] }>(
    "GET",
    `/api/v1/billing-accounts/${usdBillingAccountId}/usage/timeseries?granularity=hour`,
    customerAccess,
  );
  expect(timeseries.status).toBe(200);
  expect(timeseries.data.items.length).toBeGreaterThanOrEqual(1);

  expect(
    (
      await h.clientApi(
        "GET",
        `/api/v1/billing-accounts/${usdBillingAccountId}/usage/summary?from=not-a-date`,
        customerAccess,
      )
    ).status,
  ).toBe(400);

  h.setWebhookStatus(500);
  expect(await h.consoleRuntime.flushAlertsOnce()).toBe(2);
  const firstAttempt = await h.consoleRuntime.deliverAlertWebhooksOnce();
  expect(firstAttempt.attempted).toBe(2);
  expect(firstAttempt.delivered).toBe(0);

  const pendingRows = await h.conDb<
    { status: string; attempts: number; last_http_status: number }[]
  >`
    SELECT status, attempts, last_http_status
    FROM public.alert_deliveries
    WHERE billing_account_id = ${usdBillingAccountId}::uuid
  `;
  expect(pendingRows.length).toBe(2);
  for (const row of pendingRows) {
    expect(row.status).toBe("PENDING");
    expect(row.attempts).toBe(1);
    expect(row.last_http_status).toBe(500);
  }

  await h.conDb`
    UPDATE public.alert_deliveries
    SET next_attempt_at = now() - interval '1 second'
    WHERE billing_account_id = ${usdBillingAccountId}::uuid
  `;
  h.setWebhookStatus(200);
  const secondAttempt = await h.consoleRuntime.deliverAlertWebhooksOnce();
  expect(secondAttempt.attempted).toBe(2);
  expect(secondAttempt.delivered).toBe(2);

  const deliveredRows = await h.conDb<
    { status: string; attempts: number; last_http_status: number }[]
  >`
    SELECT status, attempts, last_http_status
    FROM public.alert_deliveries
    WHERE billing_account_id = ${usdBillingAccountId}::uuid
  `;
  expect(deliveredRows.every((r) => r.status === "DELIVERED" && r.last_http_status === 200)).toBe(
    true,
  );
  expect(h.webhookDeliveries.length).toBe(4);

  const alerts = await h.clientApi<{
    rules: Record<string, unknown>[];
    recent_deliveries: Record<string, unknown>[];
  }>("GET", `/api/v1/billing-accounts/${usdBillingAccountId}/alerts`, customerAccess);
  expect(alerts.status).toBe(200);
  expect(alerts.data.rules).toHaveLength(2);
  expect(alerts.data.recent_deliveries).toHaveLength(2);
  for (const item of [...alerts.data.rules, ...alerts.data.recent_deliveries]) {
    expect(item.webhookConfigured).toBe(true);
    expect(item).not.toHaveProperty("webhookUrl");
    expect(item).not.toHaveProperty("lastError");
  }

  await h.conDb`
    INSERT INTO public.alert_eval_queue (billing_account_id)
    VALUES (${usdBillingAccountId}::uuid)
    ON CONFLICT (billing_account_id) DO UPDATE SET dirty_at = now()
  `;
  const cooldownRun = await h.consoleRuntime.flushAlertsOnce();
  expect(cooldownRun).toBe(0);
});

registerOutboxPropertyCases();
registerAlertCases();
registerVideoTaskCases();
registerManualVideoRefundCases();

test("real Gateway settlement and Console outbox ACK complete while the monitor is blocked on its write", async () => {
  const billingAccount = await createTeamBillingAccount(
    "Usage Monitor Isolation",
    "usage-monitor-isolation",
  );
  expect(
    await h.adminApi(
      "POST",
      `/admin/v1/finance/billing-accounts/${billingAccount}/topups`,
      adminAccess,
      {
        external_ref: "usage-monitor-isolation-funds",
        amount_atoms: "50000",
      },
    ),
  ).toMatchObject({ status: 200 });
  const keyRes = await h.clientApi<{ key: string }>(
    "POST",
    `/api/v1/billing-accounts/${billingAccount}/api-keys`,
    customerAccess,
    { name: "usage-monitor-isolation" },
  );
  expect(keyRes.status).toBe(201);
  expect(
    await h.adminApi("POST", "/internal/outbox/events", h.outboxToken, {
      events: [
        {
          event_id: crypto.randomUUID(),
          request_id: crypto.randomUUID(),
          kind: "billing.settled",
          created_at: new Date(monitorWindow + 1).toISOString(),
          payload: {
            ...monitoredScope,
            charge_id: crypto.randomUUID(),
            customer_atoms: "10",
            outcome: "SETTLED",
            usage: { output_tokens: "9" },
          },
        },
      ],
    }),
  ).toMatchObject({ status: 200, data: { ingested: 1 } });

  const locked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const lock = h.conDb.begin(async (tx) => {
    await tx`LOCK TABLE public.usage_monitor_findings IN SHARE MODE`;
    locked.resolve();
    await release.promise;
  });
  let monitoring: ReturnType<typeof h.consoleRuntime.flushUsageMonitorOnce> | undefined;
  const isMonitorWaiting = async () =>
    (
      await h.conDb`
    SELECT EXISTS (
      SELECT 1 FROM pg_locks WHERE database = (SELECT oid FROM pg_database WHERE datname = current_database())
        AND relation = 'public.usage_monitor_findings'::regclass AND mode = 'RowExclusiveLock' AND NOT granted
    ) AS waiting
  `
    )[0]?.waiting === true;
  try {
    await Promise.race([locked.promise, lock]);
    monitoring = h.consoleRuntime.flushUsageMonitorOnce(monitorWindow + monitorWidth + 5000);
    await Promise.race([
      waitFor(isMonitorWaiting),
      monitoring.then(() => {
        throw new Error("Monitor finished before its write was blocked");
      }),
    ]);

    const response = await fetch(`${h.gatewayPublicUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${keyRes.data.key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: "bill-gpt",
        messages: [{ role: "user", content: "verify settlement during a monitor lock" }],
        max_tokens: 50,
      }),
    });
    expect(response.status).toBe(200);
    await response.json();
    const requestId = response.headers.get("x-request-id");
    expect(requestId).toBeTruthy();
    expect(await h.consoleRuntime.pullOutboxOnce()).toMatchObject({ acked: true });
    const [event] = await h.gwDb`
      SELECT e.event_id::text, cs.acked_seq >= e.seq AS acked
      FROM public.outbox_events e
      JOIN public.outbox_consumer_shards cs ON cs.shard = e.shard AND cs.name = ${h.consoleConfig.outboxConsumerName}
      WHERE e.request_id = ${requestId} AND e.kind = 'billing.settled'
    `;
    expect(event?.acked).toBe(true);
    expect(
      await h.conDb`
      SELECT outcome, billing_account_id::text FROM public.usage_events WHERE event_id = ${event?.event_id}
    `,
    ).toEqual([{ outcome: "SETTLED", billing_account_id: billingAccount }]);
    expect(await isMonitorWaiting()).toBe(true);
  } finally {
    release.resolve();
    await lock;
    await monitoring;
  }
  expect(await monitoring).toBe("evaluated");
  expect(
    await h.conDb`
    SELECT rule_key FROM public.usage_monitor_findings WHERE channel_id = ${monitoredScope.channel_id} AND matched
  `,
  ).toEqual([{ rule_key: "MAX_OUTPUT" }]);
});
