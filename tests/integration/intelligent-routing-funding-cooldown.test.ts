import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  createIntelligentRoutingFixture,
  flatFee,
  internalCall,
  seedRoutingProperty,
  startMockUpstream,
} from "./intelligent-routing-fixture.ts";

const fx = createIntelligentRoutingFixture("ir_funding_scope");

const desktopUser = {
  role: "user",
  content: "hi",
  agent: "main",
  conversationRequestId: "turn-1",
  startsNewUserRequest: true,
};
const desktopReply = {
  role: "assistant",
  conversationRequestId: "turn-1",
  messageId: "reply-1",
  stepSeq: 1,
  content: [{ type: "text", text: "ok", annotations: [] }],
};

test.each([
  [
    "independent client labels",
    { messages: [{ role: "user", content: "hi", displayLabel: "雪", position: 1, pinned: false }] },
    {
      messages: [
        {
          role: "user",
          content: "hi",
          displayLabel: "雪",
          position: 1,
          pinned: false,
          context_id: "remote",
        },
      ],
    },
  ],
  [
    "metadata and cache hints",
    {
      metadata: { label: "测试" },
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: "hi", cache_control: { type: "ephemeral" } }],
        },
      ],
    },
    { metadata: { ref: { id: "remote" } } },
  ],
  [
    "WorkBuddy desktop turn markers",
    { messages: [desktopUser] },
    { messages: [{ ...desktopUser, context_id: "remote" }] },
  ],
  [
    "WorkBuddy follow-up annotations",
    { messages: [desktopUser, desktopReply, { ...desktopUser, conversationRequestId: "turn-2" }] },
    {
      messages: [
        desktopUser,
        {
          ...desktopReply,
          content: [
            {
              type: "text",
              text: "ok",
              annotations: [{ type: "file_citation", file_id: "remote" }],
            },
          ],
        },
        { ...desktopUser, conversationRequestId: "turn-2" },
      ],
    },
  ],
] as const)(
  "symptom: Chat %s cause a supplier 503 despite funding for the text",
  async (_, fields, unsupported) => {
    const sent: Record<string, unknown>[] = [];
    const upstream = startMockUpstream("text-reservation", async (request) => {
      sent.push(await request.json());
      return Response.json({
        id: "text-reservation",
        object: "chat.completion",
        model: "m",
        choices: [
          { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      });
    });
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const seeded = await seedRoutingProperty(runtime, [
        {
          upstream,
          cost: 0,
          retryPolicy: {},
          supplierPricing: {
            basis: "PROVIDER_USAGE",
            rates: { input_tokens: { numerator: "1000", denominator: "1" } },
            ceilings: { input_tokens: "1048576" },
          },
        },
      ]);
      const request = { ...fields, max_tokens: 16 };
      const response = await seeded.request(request, {});
      expect(response.status, await response.text()).toBe(200);
      expect(sent).toMatchObject([request]);
      const bill = await runtime.queries.getRequestBilling(response.headers.get("x-request-id")!);
      const expectedInput =
        Buffer.byteLength(JSON.stringify(sent[0])) + 128 + 32 * fields.messages.length;
      expect(bill.hold).toMatchObject({
        state: "SETTLED",
        supplierHolds: [{ held_atoms: String(expectedInput * 1000) }],
      });
      expect(bill.charge?.supplierCostAtoms).toBe("10000");

      const rejected = await seeded.request({ ...request, ...unsupported }, {});
      expect(rejected.status).toBe(503);
      expect(await rejected.json()).toMatchObject({
        error: { code: "supplier_insufficient_balance" },
      });
      expect(upstream.calls()).toBe(1);
    } finally {
      await Promise.all([runtime.close(), upstream.stop()]);
    }
  },
);

test("symptom: a scoped regular policy cannot send a smaller funded output limit", async () => {
  const seen: number[] = [];
  const upstream = startMockUpstream("budgeted-output", async (req) => {
    const body = (await req.json()) as { max_tokens: number };
    seen.push(body.max_tokens);
    return Response.json({
      id: "budgeted-output",
      object: "chat.completion",
      model: "m",
      choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 },
    });
  });
  const runtime = createGatewayRuntime({
    config: fx.makeConfig({ minClampedOutputTokens: 1 }),
    db: fx.db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const seeded = await seedRoutingProperty(runtime, [
      {
        upstream,
        cost: 0,
        unfunded: true,
        retryPolicy: {},
        supplierPricing: {
          basis: "PROVIDER_USAGE",
          rates: { output_tokens: { numerator: "20", denominator: "1" } },
          ceilings: { output_tokens: "16" },
        },
      },
    ]);
    const channelId = seeded.channels[0]!;
    const [channel] = await fx.db<
      { account_id: string }[]
    >`SELECT account_id FROM public.channels WHERE id = ${channelId}`;
    await runtime.ledger.rechargeSupplier({
      account_id: channel!.account_id,
      currency: "USD",
      external_ref: seeded.model,
      amount_atoms: "100",
    });
    const headers = { "idempotency-key": crypto.randomUUID() };
    const call = () => seeded.request({ max_tokens: 16 }, headers);
    const denied = await call();
    expect(denied.status).toBe(503);
    expect(await denied.json()).toMatchObject({ error: { code: "supplier_insufficient_balance" } });
    expect(seen).toEqual([]);

    const path = "/internal/v1/request-reservation-policy";
    const id = crypto.randomUUID();
    const change = {
      expected_revision: 0,
      reason: "exercise bounded supplier funding",
      dry_run: false,
      default_policy: { mode: "STRICT" },
      rules: [
        {
          id,
          name: "Test model",
          scope: { model: seeded.model, channel_id: channelId, operation: ["messages", "chat"] },
          policy: {
            mode: "REGULAR",
            trigger: "BOTH",
            max_clamped_output_tokens: 4,
          },
        },
      ],
    };
    const preview = await internalCall(runtime.internalApp, "PUT", path, {
      ...change,
      dry_run: true,
    });
    expect(preview.status, JSON.stringify(preview.data)).toBe(200);
    expect(preview.data).toMatchObject({ scopes: [{ id, route_count: 1, channel_count: 1 }] });
    expect((await internalCall(runtime.internalApp, "GET", path)).data).toMatchObject({
      revision: 0,
      rules: [],
    });
    const saved = await internalCall(runtime.internalApp, "PUT", path, change);
    expect(saved.status, JSON.stringify(saved.data)).toBe(200);
    expect((await internalCall(runtime.internalApp, "GET", path)).data).toMatchObject({
      revision: 1,
      rules: [{ id, scope: { operation: ["messages", "chat"] } }],
    });
    const admitted = await call();
    expect(admitted.status, await admitted.text()).toBe(200);
    expect(admitted.headers.get("x-gateway-clamped-max-tokens")).toBe("4");
    expect(seen).toEqual([4]);
    const [hold] = await fx.db`
      SELECT h.state, h.supplier_holds->0->>'held_atoms' AS supplier_hold,
        h.supplier_holds->0->'usage_authorization'->>'output_tokens' AS authorized_output,
        c.supplier_cost_atoms::text AS supplier_cost, a.details->'reservation_policy' AS policy
      FROM public.billing_holds h JOIN public.billing_charges c USING (request_id)
      JOIN public.inference_attempt_diagnostics a ON a.attempt_id = c.selected_attempt_id
      WHERE h.request_id = ${admitted.headers.get("x-request-id")}::uuid
    `;
    expect(hold).toMatchObject({
      state: "SETTLED",
      supplier_hold: "80",
      authorized_output: "4",
      supplier_cost: "60",
      policy: { mode: "REGULAR", rule_ids: [id], clamp_reasons: ["SUPPLIER"] },
    });
    const replay = await call();
    expect(replay.status).toBe(409);
    expect(await replay.json()).toMatchObject({ error: { code: "idempotency_replayed" } });
    expect(seen).toEqual([4]);
    expect((await internalCall(runtime.internalApp, "PUT", path, change)).status).toBe(409);
    const stricter = {
      id: crypto.randomUUID(),
      name: "Strict chat",
      scope: { operation: "chat" },
      policy: { mode: "STRICT" },
    };
    const updated = await internalCall(runtime.internalApp, "PUT", path, {
      ...change,
      expected_revision: 1,
      rules: [...change.rules, stricter],
    });
    expect(updated.status).toBe(200);
    const blocked = await seeded.request({ max_tokens: 16 }, {});
    expect(blocked.status).toBe(503);
    expect(seen).toEqual([4]);
  } finally {
    await Promise.all([runtime.close(), upstream.stop()]);
  }
});

test("symptom: a stale denial and fragmented available funds block a fully funded request", async () => {
  const arrived = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const upstream = startMockUpstream("fragmented-funding", async () => {
    arrived.resolve();
    await finish.promise;
    return Response.json({
      id: "fragmented",
      object: "chat.completion",
      model: "m",
      choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    });
  });
  const runtime = createGatewayRuntime({ config: fx.makeConfig(), db: fx.db, wasmExecutor: null });
  let primary: Promise<Response> | undefined;
  try {
    await runtime.start();
    const seeded = await seedRoutingProperty(runtime, [
      { upstream, cost: 600000, unfunded: true, retryPolicy: {} },
    ]);
    const [channel] = await fx.db<{ account_id: string }[]>`
      SELECT account_id FROM public.channels WHERE id = ${seeded.channels[0]!}::uuid
    `;
    const accountId = channel!.account_id;
    await runtime.ledger.rechargeSupplier({
      account_id: accountId,
      currency: "USD",
      external_ref: seeded.model,
      amount_atoms: "944000",
    });
    const funding = async () => {
      const [snapshot] = await fx.db<
        { available: string; largest: string; reserved: string; spent: string; revision: string }[]
      >`
        SELECT sum(c.balance_atoms - c.reserved_atoms)::text AS available,
          max(c.balance_atoms - c.reserved_atoms)::text AS largest,
          sum(c.reserved_atoms)::text AS reserved, sum(c.spent_atoms)::text AS spent,
          r.revision::text FROM public.supplier_cells c
        JOIN public.supplier_root_balances r USING (account_id, currency)
        WHERE c.account_id = ${accountId}::uuid AND c.currency = 'USD'
        GROUP BY r.revision
      `;
      return snapshot!;
    };
    const before = await funding();
    expect(before).toMatchObject({ available: "944000", largest: "59000", reserved: "0" });
    const cooldowns = runtime.cluster.supplierFunding;
    expect(
      cooldowns.apply({
        kind: "denied",
        account_id: accountId,
        channel_id: seeded.channels[0]!,
        currency: "USD",
        revision: before.revision,
        rejected_atoms: "600000",
        expires_at_epoch_ms: Date.now() + 30_000,
      }),
    ).toBe(true);

    const idempotency = { "idempotency-key": crypto.randomUUID() };
    const request = Promise.resolve(seeded.request({}, idempotency));
    primary = request;
    const dispatch = await Promise.race([arrived.promise.then(() => null), request]);
    expect(dispatch === null, dispatch ? await dispatch.text() : undefined).toBe(true);
    expect(cooldowns.hint(accountId, "USD", 600000n)).toBeUndefined();
    expect(await funding()).toMatchObject({ available: "344000", reserved: "600000", spent: "0" });

    await Promise.all(
      Array.from({ length: 4 }, async (_, index) => {
        const duplicate = index % 2 === 0;
        const response = await seeded.request({}, duplicate ? idempotency : {});
        expect(response.status).toBe(duplicate ? 409 : 503);
        expect(await response.json()).toMatchObject({
          error: { code: duplicate ? "idempotency_in_progress" : "supplier_insufficient_balance" },
        });
      }),
    );
    expect(upstream.calls()).toBe(1);
    expect(await funding()).toMatchObject({ available: "344000", reserved: "600000", spent: "0" });
    const holds = await fx.db<{ count: number }[]>`
      SELECT count(*)::int AS count FROM public.billing_holds WHERE model = ${seeded.model}
    `;
    expect(holds[0]?.count).toBe(1);

    finish.resolve();
    const response = await request;
    expect(response.status, await response.text()).toBe(200);
    const replay = await seeded.request({}, idempotency);
    expect(replay.status).toBe(409);
    expect(replay.headers.get("x-request-id")).toBe(response.headers.get("x-request-id"));
    expect(await replay.json()).toMatchObject({ error: { code: "idempotency_replayed" } });
    expect(upstream.calls()).toBe(1);
    expect(await funding()).toMatchObject({ available: "344000", reserved: "0", spent: "600000" });
  } finally {
    finish.resolve();
    await primary?.catch(() => undefined);
    await Promise.all([runtime.close(), upstream.stop()]);
  }
});

test("symptom: an unfunded EUR quote on a shared channel takes a funded USD route offline", async () => {
  const upstream = startMockUpstream("shared-channel");
  const runtime = createGatewayRuntime({
    config: fx.makeConfig({ minClampedOutputTokens: 0 }),
    db: fx.db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const seeded = await seedRoutingProperty(runtime, [
      { upstream, cost: 5, retryPolicy: {} },
      { upstream, cost: 5, retryPolicy: {} },
    ]);
    const channelId = seeded.channels[0]!;
    const [route] = await fx.db<{ billing_price_id: string; account_id: string }[]>`
      SELECT r.billing_price_id, c.account_id FROM public.routes r
      JOIN public.channels c ON c.id = r.channel_id
      WHERE r.channel_id = ${channelId}::uuid AND r.model_name = ${seeded.model}
    `;
    const admin = async (method: string, path: string, value: unknown) => {
      const result = await internalCall(runtime.internalApp, method, "/internal/v1" + path, value);
      expect(result.status, JSON.stringify(result.data)).toBe(path === "/prices" ? 201 : 200);
      return result.data;
    };
    const pricedModel = async (suffix: string, atoms: string, channel = channelId) => {
      const model = seeded.model + suffix;
      const price = await admin("POST", "/prices", {
        currency: "EUR",
        side: "SUPPLIER",
        ...flatFee(atoms),
      });
      await admin("PUT", "/models", {
        name: model,
        operations: ["chat"],
        routing_strategy: "WEIGHTED",
        max_output_tokens: 16,
      });
      await admin("PUT", "/routes", {
        model_name: model,
        channel_id: channel,
        upstream_model: "m",
        operation_allowlist: ["chat"],
        billing_price_id: route!.billing_price_id,
        cost_version_id: price.id,
        priority: 1,
      });
      return model;
    };
    const expensive = await pricedModel("-expensive-eur", "200000");
    const cheap = await pricedModel("-cheap-eur", "1");
    const sibling = await pricedModel("-sibling-eur", "200000", seeded.channels[1]!);
    const topUp = (
      currency: string,
      external_ref: string,
      amount_atoms: string,
      id = route!.account_id,
    ) =>
      admin("POST", "/upstream-accounts/" + id + "/recharges", {
        currency,
        external_ref,
        amount_atoms,
      });
    const call = (model: string) => seeded.request({ model }, {});
    const expectSuccess = async (model: string) => {
      const response = await call(model);
      expect(response.status, await response.text()).toBe(200);
    };
    const expectFundingFailure = async (model = expensive) => {
      const response = await call(model);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        error: { code: "supplier_insufficient_balance" },
      });
    };

    const fundingSummary = async () =>
      (
        await internalCall(
          runtime.internalApp,
          "GET",
          "/internal/v1/health/channels/summary?channel_id=" + channelId,
        )
      ).data.channels as { effective_status: string; supplier_funding_cooldowns: unknown[] }[];

    await topUp("EUR", "seed-eur", "1024");
    await expectSuccess(seeded.model);
    await expectFundingFailure();
    expect(upstream.calls()).toBe(1);
    const [initialSummary] = await fundingSummary();
    const [customer] = await fx.db<
      { id: string }[]
    >`SELECT id FROM public.billing_accounts WHERE name = ${seeded.model}`;
    const freeze = (frozen: boolean) =>
      admin("POST", "/wallets/" + customer!.id + "/freeze", {
        frozen,
        currency: "USD",
        reason: "verify wallet and funding admission order",
      });
    await freeze(true);
    const blockedWallet = await call(expensive);
    expect(blockedWallet.status, await blockedWallet.text()).toBe(403);
    await freeze(false);
    await expectSuccess(seeded.model);
    await expectSuccess(cheap);
    await topUp("USD", "extra-usd", "1000");
    await expectFundingFailure(sibling);
    expect(await fundingSummary()).toEqual([
      expect.objectContaining({
        effective_status: "HEALTHY",
        supplier_funding_cooldowns: [
          expect.objectContaining({ currency: "EUR", minimum_atoms: "200000" }),
        ],
      }),
    ]);
    await topUp("EUR", "seed-eur", "1024");
    await expectFundingFailure();
    expect((await fundingSummary())[0]?.supplier_funding_cooldowns).toEqual(
      initialSummary?.supplier_funding_cooldowns,
    );
    expect(upstream.calls()).toBe(3);
    await topUp("EUR", "fund-eur", "100000000", route!.account_id.toUpperCase());
    expect((await fundingSummary())[0]?.supplier_funding_cooldowns).toEqual([]);
    await runtime.healthCollector.flush();
    const events = await internalCall(
      runtime.internalApp,
      "GET",
      "/internal/v1/health/channels/events?channel_id=" + seeded.channels[1]!.toUpperCase(),
    );
    expect(events.status).toBe(200);
    expect(events.data.items).toContainEqual(
      expect.objectContaining({
        event_type: "FUNDING_COOLDOWN",
        channel_id: channelId,
        detail: expect.objectContaining({ currency: "EUR", rejected_atoms: "200000" }),
      }),
    );
    expect(events.data.items).toContainEqual(
      expect.objectContaining({
        event_type: "FUNDING_CLEARED",
        channel_id: null,
        detail: expect.objectContaining({ currency: "EUR" }),
      }),
    );
    await expectSuccess(expensive);
    expect(upstream.calls()).toBe(4);

    const afterLostEvent = await pricedModel("-no-broadcast", "100000000");
    await expectFundingFailure(afterLostEvent);
    expect(upstream.calls()).toBe(4);
    await runtime.ledger.rechargeSupplier({
      account_id: route!.account_id,
      currency: "EUR",
      external_ref: "fund-without-event",
      amount_atoms: "100000000000",
    });
    await expectSuccess(afterLostEvent);
    expect((await fundingSummary())[0]?.supplier_funding_cooldowns).toEqual([]);
    expect(upstream.calls()).toBe(5);
  } finally {
    await Promise.all([runtime.close(), upstream.stop()]);
  }
});
