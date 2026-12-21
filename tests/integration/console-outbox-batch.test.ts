import { afterAll, beforeAll, expect, test } from "bun:test";
import { createConsoleDrizzle } from "../../apps/console-api/src/db/schema.ts";
import {
  ingestOutboxEvents,
  type IncomingOutboxEvent,
} from "../../apps/console-api/src/outbox-consumer.ts";
import { createWorkerRunner } from "@gateway/worker";
import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { createConsoleTestHarness } from "./helpers/console-harness.ts";

let h: Awaited<ReturnType<typeof createConsoleTestHarness>>;
let adminAccess = "";
let customerAccess = "";
let primaryAccountId = "";
let secondaryAccountId = "";
let primaryKey = "";

beforeAll(async () => {
  h = await createConsoleTestHarness({
    gatewayConfigOverrides: {
      ledgerReservationMode: "leased_fast",
      outboxCoalescingMode: "batch",
      microBatchWindowMs: 5,
    },
    consoleConfigOverrides: {
      allowPrivateAlertWebhooks: true,
    },
  });
  const admin = await h.bootstrapAdmin();
  adminAccess = admin.accessToken;
  const user = await h.registerUser("batch-outbox@example.test");
  customerAccess = user.accessToken;
  primaryAccountId = user.defaultBillingAccountId;
  const user2 = await h.registerUser("batch-outbox-2@example.test");
  secondaryAccountId = user2.defaultBillingAccountId;

  const upstream = await h.adminApi<{ id: string }>(
    "POST",
    "/admin/v1/upstream-accounts",
    adminAccess,
    { name: "batch-up" },
  );
  expect(upstream.status).toBe(201);
  expect(
    (
      await h.adminApi(
        "POST",
        `/admin/v1/upstream-accounts/${upstream.data.id}/recharges`,
        adminAccess,
        {
          currency: "USD",
          external_ref: "batch-up-fund",
          amount_atoms: "100000000",
        },
      )
    ).status,
  ).toBe(200);

  const channel = await h.createActiveChannel<{ id: string }>(adminAccess, {
    account_id: upstream.data.id,
    name: "batch-ch",
    adapter_version_id: builtinAdapterVersionId("openai"),
    base_url: h.mockUrl,
    api_key: "sk-batch-up",
    rpm: 1000,
    concurrency: 100,
  });
  expect(channel.status).toBe(201);

  const custPrice = await h.adminApi<{ id: string; currentPriceVersionId: string }>(
    "POST",
    "/admin/v1/pricing-templates",
    adminAccess,
    {
      name: "batch-cust",
      side: "CUSTOMER",
      currency: "USD",
      rates: {
        input_tokens: { numerator: "10", denominator: "1" },
        output_tokens: { numerator: "20", denominator: "1" },
      },
      ceilings: { input_tokens: "1000", output_tokens: "256" },
    },
  );
  expect(custPrice.status).toBe(201);
  const supPrice = await h.adminApi<{ id: string; currentPriceVersionId: string }>(
    "POST",
    "/admin/v1/pricing-templates",
    adminAccess,
    {
      name: "batch-sup",
      side: "SUPPLIER",
      currency: "USD",
      rates: {
        input_tokens: { numerator: "2", denominator: "1" },
        output_tokens: { numerator: "4", denominator: "1" },
      },
      ceilings: { input_tokens: "1000", output_tokens: "256" },
    },
  );
  expect(supPrice.status).toBe(201);

  expect(
    (
      await h.adminApi("POST", "/admin/v1/models", adminAccess, {
        name: "batch-gpt",
        display_name: "Batch GPT",
        operations: ["chat"],
        max_output_tokens: 128,
        market_price_version_id: custPrice.data.currentPriceVersionId,
      })
    ).status,
  ).toBe(201);
  expect(
    (
      await h.adminApi("POST", "/admin/v1/routes", adminAccess, {
        model_name: "batch-gpt",
        channel_id: channel.data.id,
        upstream_model: "batch-gpt",
        operation_allowlist: ["chat"],
        billing_price_id: custPrice.data.currentPriceVersionId,
        cost_version_id: supPrice.data.currentPriceVersionId,
      })
    ).status,
  ).toBe(201);

  expect(
    (
      await h.adminApi(
        "POST",
        `/admin/v1/finance/billing-accounts/${primaryAccountId}/topups`,
        adminAccess,
        {
          currency: "USD",
          external_ref: "batch-topup-1",
          amount_atoms: "100000000",
        },
      )
    ).status,
  ).toBe(200);
  const keyRes = await h.clientApi<{ key: string }>(
    "POST",
    `/api/v1/billing-accounts/${primaryAccountId}/api-keys`,
    customerAccess,
    { name: "batch-key" },
  );
  expect(keyRes.status).toBe(201);
  primaryKey = keyRes.data.key;
  await h.gateway.snapshot.pollEpoch();
}, 30_000);

afterAll(async () => {
  await h.close();
});

test("ingestOutboxEvents produces identical usage_events, rollups, alerts, and idempotent replay for billing.settled_batch and per-event billing.settled", async () => {
  const orm = createConsoleDrizzle(h.conDb);
  const createdAt = "2026-12-20T14:30:00.000Z";
  const batchModel = "batch-equiv-model";
  const batchV2Model = "batch-v2-equiv-model";
  const singleModel = "single-equiv-model";

  const makeItems = (model: string) => [
    {
      event_id: crypto.randomUUID(),
      charge_id: crypto.randomUUID(),
      request_id: crypto.randomUUID(),
      billing_account_id: primaryAccountId,
      api_key_id: crypto.randomUUID(),
      attempt_id: crypto.randomUUID(),
      channel_id: crypto.randomUUID(),
      model,
      operation: "chat",
      currency: "USD",
      pricing_override_id: null,
      usage: {
        input_tokens: "40",
        output_tokens: "15",
        cached_input_tokens: "5",
        cache_write_tokens: "7",
        reasoning_tokens: "3",
      },
      customer_atoms: "700",
      funded_atoms: "700",
      debt_atoms: "0",
      supplier_cost_atoms: "140",
      outcome: "SETTLED",
      wallet_available_atoms: "99999300",
    },
    {
      event_id: crypto.randomUUID(),
      charge_id: crypto.randomUUID(),
      request_id: crypto.randomUUID(),
      billing_account_id: secondaryAccountId,
      api_key_id: crypto.randomUUID(),
      attempt_id: crypto.randomUUID(),
      channel_id: crypto.randomUUID(),
      model,
      operation: "chat",
      currency: "USD",
      pricing_override_id: null,
      usage: {
        input_tokens: "60",
        output_tokens: "25",
        cached_input_tokens: "10",
        cache_write_5m_tokens: "4",
        cache_write_1h_tokens: "6",
        reasoning_tokens: "8",
      },
      customer_atoms: "1100",
      funded_atoms: "1100",
      debt_atoms: "0",
      supplier_cost_atoms: "220",
      outcome: "SETTLED",
      wallet_available_atoms: "50000",
    },
    {
      event_id: crypto.randomUUID(),
      charge_id: crypto.randomUUID(),
      request_id: crypto.randomUUID(),
      billing_account_id: primaryAccountId,
      api_key_id: crypto.randomUUID(),
      attempt_id: crypto.randomUUID(),
      channel_id: crypto.randomUUID(),
      model,
      operation: "chat",
      currency: "USD",
      pricing_override_id: null,
      usage: { input_tokens: "20", output_tokens: "10" },
      customer_atoms: "400",
      funded_atoms: "400",
      debt_atoms: "0",
      supplier_cost_atoms: "80",
      outcome: "SETTLED",
      wallet_available_atoms: "99998900",
    },
  ];

  const batchItems = makeItems(batchModel);
  const batchV2Items = makeItems(batchV2Model);
  const singleItems = makeItems(singleModel);
  const batchEvent: IncomingOutboxEvent = {
    seq: "5001",
    event_id: batchItems[0]!.event_id,
    kind: "billing.settled_batch",
    request_id: null,
    billing_account_id: primaryAccountId,
    payload: { version: 1, count: batchItems.length, items: batchItems },
    created_at: createdAt,
  };
  const b64 = (uuid: string) => Buffer.from(uuid.replaceAll("-", ""), "hex").toString("base64url");
  const v2Accounts = [primaryAccountId, secondaryAccountId];
  const v2Keys = batchV2Items.map((item) => item.api_key_id);
  const v2Channels = batchV2Items.map((item) => item.channel_id);
  const v2Balances = batchV2Items.map((item) => item.wallet_available_atoms);
  const v2Usages = batchV2Items.map((item) => item.usage);
  const batchV2Event: IncomingOutboxEvent = {
    seq: "5501",
    event_id: batchV2Items[0]!.event_id,
    kind: "billing.settled_batch",
    request_id: null,
    billing_account_id: primaryAccountId,
    payload: {
      version: 2,
      count: batchV2Items.length,
      dict: {
        accounts: v2Accounts,
        keys: v2Keys,
        channels: v2Channels,
        models: [batchV2Model],
        operations: ["chat"],
        currencies: ["USD"],
        overrides: [null],
        balances: v2Balances,
        usages: v2Usages,
      },
      rows: batchV2Items.map((item, idx) => [
        b64(item.event_id),
        b64(item.charge_id),
        b64(item.request_id),
        b64(item.attempt_id),
        v2Accounts.indexOf(item.billing_account_id),
        idx,
        idx,
        0,
        0,
        0,
        0,
        idx,
        idx,
        item.customer_atoms,
        item.supplier_cost_atoms,
      ]),
    },
    created_at: createdAt,
  };
  const singleEvents: IncomingOutboxEvent[] = singleItems.map((item, idx) => ({
    seq: String(6001 + idx),
    event_id: item.event_id,
    kind: "billing.settled",
    request_id: item.request_id,
    billing_account_id: item.billing_account_id,
    payload: item,
    created_at: createdAt,
  }));

  const batchRes = await ingestOutboxEvents(h.conDb, orm, [batchEvent]);
  expect(batchRes).toEqual({ received: 3, ingested: 3 });
  const batchV2Res = await ingestOutboxEvents(h.conDb, orm, [batchV2Event]);
  expect(batchV2Res).toEqual({ received: 3, ingested: 3 });
  const singleRes = await ingestOutboxEvents(h.conDb, orm, singleEvents);
  expect(singleRes).toEqual({ received: 3, ingested: 3 });

  const [replayBatch1, replayBatch2, replayBatchV2, replayIndividual] = await Promise.all([
    ingestOutboxEvents(h.conDb, orm, [batchEvent]),
    h.adminApi<{ received: number; ingested: number }>(
      "POST",
      "/internal/outbox/events",
      h.outboxToken,
      { events: [batchEvent] },
    ),
    h.adminApi<{ received: number; ingested: number }>(
      "POST",
      "/internal/outbox/events",
      h.outboxToken,
      { events: [batchV2Event] },
    ),
    ingestOutboxEvents(
      h.conDb,
      orm,
      batchItems.map((item) => ({
        seq: "5001",
        event_id: item.event_id,
        kind: "billing.settled",
        request_id: item.request_id,
        billing_account_id: item.billing_account_id,
        payload: item,
        created_at: createdAt,
      })),
    ),
  ]);
  expect(replayBatch1).toEqual({ received: 3, ingested: 0 });
  expect(replayBatch2.status).toBe(200);
  expect(replayBatch2.data).toMatchObject({ received: 3, ingested: 0 });
  expect(replayBatchV2.status).toBe(200);
  expect(replayBatchV2.data).toMatchObject({ received: 3, ingested: 0 });
  expect(replayIndividual).toEqual({ received: 3, ingested: 0 });

  const queryProjection = async (model: string) => {
    const events = await h.conDb`
      SELECT billing_account_id::text, kind, operation, currency, outcome,
        customer_atoms::text, supplier_cost_atoms::text,
        input_tokens::text, output_tokens::text,
        cached_input_tokens::text, cache_write_tokens::text, reasoning_tokens::text
      FROM public.usage_events
      WHERE model = ${model}
      ORDER BY billing_account_id, customer_atoms
    `;
    const daily = await h.conDb`
      SELECT bucket_day::text, billing_account_id::text, operation, currency,
        sum(request_count)::text AS request_count,
        sum(customer_atoms)::text AS customer_atoms,
        sum(supplier_cost_atoms)::text AS supplier_cost_atoms,
        sum(input_tokens)::text AS input_tokens,
        sum(output_tokens)::text AS output_tokens,
        sum(cached_input_tokens)::text AS cached_input_tokens,
        sum(cache_write_tokens)::text AS cache_write_tokens,
        sum(reasoning_tokens)::text AS reasoning_tokens
      FROM public.usage_daily_rollups
      WHERE model = ${model}
      GROUP BY bucket_day, billing_account_id, operation, currency
      ORDER BY billing_account_id
    `;
    const hourly = await h.conDb`
      SELECT bucket_hour::text, billing_account_id::text, operation, currency,
        sum(request_count)::text AS request_count,
        sum(customer_atoms)::text AS customer_atoms,
        sum(supplier_cost_atoms)::text AS supplier_cost_atoms,
        sum(input_tokens)::text AS input_tokens,
        sum(output_tokens)::text AS output_tokens,
        sum(cached_input_tokens)::text AS cached_input_tokens,
        sum(cache_write_tokens)::text AS cache_write_tokens,
        sum(reasoning_tokens)::text AS reasoning_tokens
      FROM public.usage_hourly_rollups
      WHERE model = ${model}
      GROUP BY bucket_hour, billing_account_id, operation, currency
      ORDER BY billing_account_id
    `;
    return { events, daily, hourly };
  };

  const singleProjection = await queryProjection(singleModel);
  expect(await queryProjection(batchModel)).toEqual(singleProjection);
  expect(await queryProjection(batchV2Model)).toEqual(singleProjection);
  const queuedAlerts = await h.conDb<{ billing_account_id: string }[]>`
    SELECT billing_account_id::text
    FROM public.alert_eval_queue
    WHERE billing_account_id IN (${primaryAccountId}::uuid, ${secondaryAccountId}::uuid)
    ORDER BY billing_account_id
  `;
  expect(queuedAlerts.map((r) => r.billing_account_id)).toEqual(
    [primaryAccountId, secondaryAccountId].sort(),
  );
});

test("Gateway batch outbox events flow through Worker webhook delivery and Console pull into usage rollups", async () => {
  await h.gwDb`DELETE FROM public.outbox_events`;
  const infer = () =>
    fetch(`${h.gatewayPublicUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${primaryKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "batch-gpt",
        messages: [{ role: "user", content: "hello batch" }],
        max_tokens: 64,
      }),
    });

  const warmups = await Promise.all(Array.from({ length: 16 }, () => infer()));
  for (const res of warmups) {
    expect(res.status).toBe(200);
    await res.text();
  }

  const responses = await Promise.all(Array.from({ length: 4 }, () => infer()));
  for (const res of responses) {
    expect(res.status).toBe(200);
    await res.text();
  }

  const outboxKinds = await h.gwDb<{ kind: string; version: string | null; cnt: number }[]>`
    SELECT kind, payload->>'version' AS version, count(*)::int AS cnt
    FROM public.outbox_events
    GROUP BY kind, payload->>'version'
  `;
  expect(
    outboxKinds.some((row) => row.kind === "billing.settled_batch" && row.version === "2"),
  ).toBe(true);

  const workerStats = await h.worker!.runOnce(false);
  expect(workerStats.is_leader).toBe(true);
  expect(workerStats.delivered_outbox_events).toBeGreaterThanOrEqual(1);

  const pulled = await h.consoleRuntime.pullOutboxOnce();
  expect(pulled.acked).toBe(true);
  expect(pulled.ingested).toBe(0);

  const [usage] = await h.conDb<{ cnt: number }[]>`
    SELECT count(*)::int AS cnt
    FROM public.usage_events
    WHERE billing_account_id = ${primaryAccountId}::uuid AND model = 'batch-gpt'
  `;
  expect(usage?.cnt).toBe(20);
});

test("Worker pruneHotTables respects leadership, updates metrics, and runs in runOnce only when ledgerPrune is enabled", async () => {
  const [wallet] = await h.gwDb<{ id: string }[]>`
    SELECT id::text FROM public.wallets WHERE billing_account_id = ${primaryAccountId}::uuid LIMIT 1
  `;
  expect(wallet?.id).toBeTruthy();

  const oldTs = new Date(Date.now() - 100 * 3_600_000).toISOString();
  const futureTs = new Date(Date.now() + 60_000).toISOString();
  const hold1 = crypto.randomUUID();
  const hold2 = crypto.randomUUID();
  const log1 = crypto.randomUUID();
  const log2 = crypto.randomUUID();

  await h.gwDb`
    INSERT INTO public.billing_holds (
      request_id, billing_account_id, wallet_id, operation, model, fingerprint,
      held_atoms, credit_atoms, lot_allocations, supplier_holds, state, expires_at, created_at, closed_at
    ) VALUES
      (${hold1}::uuid, ${primaryAccountId}::uuid, ${wallet!.id}::uuid, 'chat', 'batch-gpt', 'fp-w1', 0, 0, '[]'::jsonb, '[]'::jsonb, 'SETTLED', ${futureTs}::timestamptz, ${oldTs}::timestamptz, ${oldTs}::timestamptz),
      (${hold2}::uuid, ${primaryAccountId}::uuid, ${wallet!.id}::uuid, 'chat', 'batch-gpt', 'fp-w2', 0, 0, '[]'::jsonb, '[]'::jsonb, 'SETTLED', ${futureTs}::timestamptz, ${oldTs}::timestamptz, ${oldTs}::timestamptz)
  `;
  await h.gwDb`
    INSERT INTO public.inference_request_logs (request_id, started_at, duration_ms, operation, status, attempts)
    VALUES
      (${log1}::uuid, ${new Date(Date.now() - 40 * 86_400_000).toISOString()}::timestamptz, 10, 'chat', 200, '[]'::jsonb),
      (${log2}::uuid, ${new Date(Date.now() - 40 * 86_400_000).toISOString()}::timestamptz, 10, 'chat', 200, '[]'::jsonb)
  `;

  const leaseKey = 91827364;
  const disabledLeader = createWorkerRunner({ db: h.gwDb, leaseKey });
  const standby = createWorkerRunner({
    db: h.gwDb,
    leaseKey,
    ledgerPrune: { enabled: true, batchLimit: 1 },
  });
  const enabledLeader = createWorkerRunner({
    db: h.gwDb,
    leaseKey,
    ledgerPrune: {
      enabled: true,
      settledHoldRetentionHours: 72,
      requestLogRetentionDays: 30,
      batchLimit: 1,
    },
  });

  try {
    expect((await disabledLeader.runOnce(false)).is_leader).toBe(true);
    expect(disabledLeader.metrics()).toContain("stg_worker_ledger_prune_enabled 0\n");
    const afterDisabled = await h.gwDb<{ n: number }[]>`
      SELECT count(*)::int AS n FROM public.billing_holds WHERE request_id IN (${hold1}::uuid, ${hold2}::uuid)
    `;
    expect(afterDisabled[0]?.n).toBe(2);

    expect(await standby.pruneHotTables()).toEqual({
      pruned_holds: 0,
      pruned_outbox: 0,
      pruned_request_logs: 0,
    });
    expect(standby.metrics()).toContain("stg_worker_ledger_prune_enabled 1\n");

    const directPruned = await disabledLeader.pruneHotTables();
    expect(directPruned.pruned_holds).toBeGreaterThanOrEqual(2);
    expect(directPruned.pruned_request_logs).toBeGreaterThanOrEqual(2);
    expect(disabledLeader.metrics()).toContain(
      `stg_worker_pruned_holds_total ${directPruned.pruned_holds}\n`,
    );
    expect(disabledLeader.metrics()).toContain(
      `stg_worker_pruned_request_logs_total ${directPruned.pruned_request_logs}\n`,
    );

    await disabledLeader.stop();

    const hold3 = crypto.randomUUID();
    await h.gwDb`
      INSERT INTO public.billing_holds (
        request_id, billing_account_id, wallet_id, operation, model, fingerprint,
        held_atoms, credit_atoms, lot_allocations, supplier_holds, state, expires_at, created_at, closed_at
      ) VALUES (
        ${hold3}::uuid, ${primaryAccountId}::uuid, ${wallet!.id}::uuid, 'chat', 'batch-gpt', 'fp-w3',
        0, 0, '[]'::jsonb, '[]'::jsonb, 'SETTLED', ${futureTs}::timestamptz, ${oldTs}::timestamptz, ${oldTs}::timestamptz
      )
    `;
    expect((await enabledLeader.runOnce(false)).is_leader).toBe(true);
    expect(enabledLeader.metrics()).toContain("stg_worker_pruned_holds_total 1\n");
    const remaining = await h.gwDb<{ n: number }[]>`
      SELECT count(*)::int AS n FROM public.billing_holds WHERE request_id = ${hold3}::uuid
    `;
    expect(remaining[0]?.n).toBe(0);
  } finally {
    await Promise.all([disabledLeader.stop(), standby.stop(), enabledLeader.stop()]);
  }
});
