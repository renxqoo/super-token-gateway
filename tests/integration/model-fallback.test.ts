import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { WebhookPluginExecutor } from "@gateway/plugin-engine";
import { waitFor } from "./adversarial-billing-fixture.ts";
import {
  db,
  fakeUpstream,
  internalCall,
  makeConfig,
  registerRoutingFixture,
  setup,
} from "./smart-routing-fixture.ts";

registerRoutingFixture();

function chat(key: string, model: string, models: string[], idempotencyKey?: string) {
  return new Request("http://gateway.local/v1/chat/completions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
    },
    body: JSON.stringify({
      model,
      models,
      messages: [{ role: "user", content: "test fallback" }],
      max_tokens: 20,
    }),
  });
}

const fixedRequestPrice = (atoms: string) => ({
  basis: "REQUEST_COMPLETION" as const,
  rates: { requests: { numerator: atoms, denominator: "1" } },
  ceilings: { requests: "1" },
});

test("symptom: a known failed model prevents idempotent fallback or splits the request and its ledger", async () => {
  const entered = Promise.withResolvers<void>();
  const reject = Promise.withResolvers<void>();
  const primary = fakeUpstream("primary-refusal", {
    async respond() {
      entered.resolve();
      await reject.promise;
      return Response.json({ error: { message: "Local known failure" } }, { status: 503 });
    },
  });
  const standby = fakeUpstream("successful-backup");
  const runtime = createGatewayRuntime({
    config: makeConfig({ accessLog: false }),
    db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const first = await setup(runtime, [primary]);
    const second = await setup(runtime, [standby]);
    const grant = await internalCall(
      runtime.internalApp,
      "POST",
      `/internal/v1/wallets/${first.billingAccountId}/credits`,
      {
        currency: "USD",
        external_ref: crypto.randomUUID(),
        amount_atoms: "5000",
        kind: "GRANT",
        models: [first.model],
      },
    );
    expect(grant.status).toBe(200);
    const idempotencyKey = crypto.randomUUID();
    const invoke = () =>
      runtime.fetchPublic(chat(first.key, first.model, [second.model], idempotencyKey));
    const pending = invoke();
    await entered.promise;
    const simultaneous = await invoke();
    expect(simultaneous.status).toBe(409);
    expect(await simultaneous.json()).toMatchObject({ error: { code: "idempotency_in_progress" } });
    reject.resolve();
    const result = await pending;
    const content = await result.text();
    expect(result.status, content).toBe(200);
    expect(JSON.parse(content)).toMatchObject({
      choices: [{ message: { content: "successful-backup" } }],
    });
    const requestId = result.headers.get("x-request-id");
    expect(requestId).toBe(simultaneous.headers.get("x-request-id"));
    expect(result.headers.get("x-gateway-routed-model")).toBe(second.model);
    const replay = await invoke();
    expect(replay.status).toBe(409);
    expect(await replay.json()).toMatchObject({ error: { code: "idempotency_replayed" } });
    expect(replay.headers.get("x-request-id")).toBe(requestId);
    const conflict = await runtime.fetchPublic(chat(first.key, first.model, [], idempotencyKey));
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ error: { code: "idempotency_conflict" } });
    expect(primary.calls()).toBe(1);
    expect(standby.calls()).toBe(1);
    expect(await first.holdsByState()).toEqual({ SETTLED: 1 });
    expect(await runtime.queries.getRequestBilling(requestId!)).toMatchObject({
      hold: {
        model: second.model,
        supplierHolds: [
          { model: first.model, state: "RELEASED" },
          { model: second.model, state: "SETTLED" },
        ],
      },
      charge: { requestId, model: second.model, customerAtoms: "15" },
    });
    await waitFor(async () => {
      const { data } = await internalCall(
        runtime.internalApp,
        "GET",
        `/internal/v1/request-logs?request_id=${requestId}&outcome=success`,
      );
      if (!Array.isArray(data.items) || !data.items.length) return false;
      expect(data.items).toEqual([
        expect.objectContaining({
          request_id: requestId,
          model: second.model,
          attempts: [
            expect.objectContaining({ status: 503 }),
            expect.objectContaining({ status: 200 }),
          ],
        }),
      ]);
      return true;
    });
    const [restricted] = await db`
      SELECT l.available_atoms::text, l.reserved_atoms::text, l.spent_atoms::text
      FROM public.wallet_lots l JOIN public.wallets w ON w.id = l.wallet_id
      WHERE w.billing_account_id = ${first.billingAccountId} AND l.kind = 'GRANT'
    `;
    expect(restricted).toEqual({ available_atoms: "5000", reserved_atoms: "0", spent_atoms: "0" });
    expect(await first.wallet()).toMatchObject({ reserved_atoms: "0", spent_atoms: "15" });
    expect(await first.audit()).toMatchObject({ ok: true });
  } finally {
    reject.resolve();
    primary.server.stop(true);
    standby.server.stop(true);
    await runtime.close();
  }
});

test("symptom: a known failed attempt becomes UNKNOWN when the fallback has no route", async () => {
  const primary = fakeUpstream("known-primary-failure", { status: 503 });
  const runtime = createGatewayRuntime({
    config: makeConfig({ accessLog: false }),
    db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const first = await setup(runtime, [primary]);
    const second = await setup(runtime, []);
    const response = await runtime.fetchPublic(chat(first.key, first.model, [second.model]));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "no_route" } });
    expect(primary.calls()).toBe(1);
    expect(await first.holdsByState()).toEqual({ RELEASED: 1 });
    expect(await first.wallet()).toMatchObject({ reserved_atoms: "0", spent_atoms: "0" });
    expect(await first.audit()).toMatchObject({ ok: true, open_holds: 0, unknown_holds: 0 });
  } finally {
    primary.server.stop(true);
    await runtime.close();
  }
});

test.each([false, true])(
  "symptom: model fallback retries ambiguous dispatch when same-model retry_on_ambiguous is %s",
  async (retryOnAmbiguous) => {
    const finish = Promise.withResolvers<void>();
    const primary = fakeUpstream("unknown-primary", {
      async respond() {
        await finish.promise;
        return Response.json({});
      },
    });
    const standby = fakeUpstream("must-not-dispatch");
    const runtime = createGatewayRuntime({
      config: makeConfig({ accessLog: false, attemptTimeoutMs: 100 }),
      db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const first = await setup(runtime, [primary], { retryOnAmbiguous });
      const second = await setup(runtime, [standby]);
      const result = await runtime.fetchPublic(chat(first.key, first.model, [second.model]));
      expect(result.status).toBe(504);
      expect(await result.json()).toMatchObject({ error: { code: "upstream_timeout" } });
      expect(primary.calls()).toBe(1);
      expect(standby.calls()).toBe(0);
      expect(await first.holdsByState()).toEqual({ UNKNOWN: 1 });
      expect(await first.charges()).toEqual({ n: 0, u: 0, atoms: "0" });
      await first.resolveUnknownHolds();
      expect(await first.audit()).toMatchObject({ ok: true });
    } finally {
      finish.resolve();
      primary.server.stop(true);
      standby.server.stop(true);
      await runtime.close();
    }
  },
);

test("symptom: model fallback leaves a hold open when a later backup route blocks the input", async () => {
  const primary = fakeUpstream("prior-reservation", { status: 503 });
  const unfunded = fakeUpstream("cannot-fund");
  const blocked = fakeUpstream("moderated");
  const webhook = new WebhookPluginExecutor({
    async fetchImpl() {
      return Response.json({ action: "BLOCK", rule_code: "fixture_block", http_status: 400 });
    },
  });
  const runtime = createGatewayRuntime({
    config: makeConfig({ accessLog: false }),
    db,
    wasmExecutor: null,
    webhookExecutor: webhook,
  });
  try {
    const plugin = await runtime.catalog.upsertPlugin({
      name: "fixture-model-fallback-block",
      version: "1.0.0",
      kind: "WEBHOOK",
      webhook_config: {
        url: "http://moderation.test/check",
        stream_mode: "HOLD_UNTIL_APPROVED",
        window_chars: 16,
        timeout_ms: 1_000,
      },
      manifest: { hooks: ["on_request"] },
    });
    await db`UPDATE public.plugins SET enabled = true WHERE id = ${plugin.id}`;
    await runtime.start();
    const first = await setup(runtime, [primary]);
    const second = await setup(runtime, [unfunded, blocked], {
      priority: [10, 0],
      supplierPrices: [fixedRequestPrice("2000000000"), fixedRequestPrice("1")],
      contentPluginId: (index) => (index === 1 ? plugin.id : undefined),
    });
    const result = await runtime.fetchPublic(chat(first.key, first.model, [second.model]));
    expect(result.status).toBe(400);
    expect(await result.json()).toMatchObject({ error: { rule_code: "fixture_block" } });
    expect(primary.calls()).toBe(1);
    expect(unfunded.calls()).toBe(0);
    expect(blocked.calls()).toBe(0);
    expect(await first.holdsByState()).toEqual({ RELEASED: 1 });
    expect(await first.wallet()).toMatchObject({ reserved_atoms: "0", spent_atoms: "0" });
    expect(await first.audit()).toMatchObject({ ok: true, open_holds: 0 });
  } finally {
    primary.server.stop(true);
    unfunded.server.stop(true);
    blocked.server.stop(true);
    await runtime.close();
  }
});

test("symptom: a cheaper fallback is rejected when its exact quote can be funded", async () => {
  const primary = fakeUpstream("requires-reallocation", { status: 503 });
  const backup = fakeUpstream("affordable");
  const runtime = createGatewayRuntime({
    config: makeConfig({ accessLog: false }),
    db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const supplier = fixedRequestPrice("1");
    const first = await setup(runtime, [primary], {
      prices: { customer: fixedRequestPrice("100"), supplier },
    });
    const second = await setup(runtime, [backup], {
      prices: { customer: fixedRequestPrice("20"), supplier },
    });
    const account = await internalCall(
      runtime.internalApp,
      "PUT",
      "/internal/v1/billing-accounts",
      {
        name: "exact-fallback-funds",
        currency: "USD",
      },
    );
    expect(account.status).toBe(200);
    const accountId = String(account.data.id);
    const key = await internalCall(runtime.internalApp, "PUT", "/internal/v1/api-keys", {
      billing_account_id: accountId,
      name: "exact-fallback-funds",
      spend_limit_atoms: "100",
    });
    expect(key.status).toBe(200);
    const credit = (kind: "GRANT" | "CASH", amount: string, models: string[]) =>
      internalCall(runtime.internalApp, "POST", `/internal/v1/wallets/${accountId}/credits`, {
        currency: "USD",
        external_ref: crypto.randomUUID(),
        amount_atoms: amount,
        kind,
        models,
      });
    expect((await credit("GRANT", "100", [first.model])).status).toBe(200);
    expect((await credit("CASH", "20", [])).status).toBe(200);

    const result = await runtime.fetchPublic(
      chat(String(key.data.key), first.model, [second.model]),
    );
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({
      choices: [{ message: { content: "affordable" } }],
    });
    expect(primary.calls()).toBe(1);
    expect(backup.calls()).toBe(1);
    const requestId = result.headers.get("x-request-id")!;
    expect(await runtime.queries.getRequestBilling(requestId)).toMatchObject({
      hold: { heldAtoms: "20", state: "SETTLED" },
      charge: { model: second.model, customerAtoms: "20" },
    });
    const { data: wallet } = await internalCall(
      runtime.internalApp,
      "GET",
      `/internal/v1/wallets/${accountId}`,
    );
    expect(wallet).toMatchObject({
      available_atoms: "100",
      reserved_atoms: "0",
      spent_atoms: "20",
    });
    const [persisted] =
      await db`SELECT reserved_atoms::text, spent_atoms::text FROM public.api_keys WHERE id = ${key.data.id}`;
    expect(persisted).toMatchObject({ reserved_atoms: "0", spent_atoms: "20" });
    expect(await first.audit()).toMatchObject({ ok: true, open_holds: 0 });
  } finally {
    primary.server.stop(true);
    backup.server.stop(true);
    await runtime.close();
  }
});

test("symptom: an unfunded primary supplier blocks a funded fallback model before dispatch", async () => {
  const primary = fakeUpstream("unfunded-primary");
  const backup = fakeUpstream("funded-alternative");
  const runtime = createGatewayRuntime({
    config: makeConfig({ accessLog: false }),
    db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const prices = { customer: fixedRequestPrice("2"), supplier: fixedRequestPrice("2000000000") };
    const first = await setup(runtime, [primary], { prices });
    const second = await setup(runtime, [backup]);
    const result = await runtime.fetchPublic(chat(first.key, first.model, [second.model]));
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({
      choices: [{ message: { content: "funded-alternative" } }],
    });
    expect(primary.calls()).toBe(0);
    expect(backup.calls()).toBe(1);
    expect(await first.holdsByState()).toEqual({ SETTLED: 1 });
    expect(await first.charges()).toEqual({ n: 1, u: 1, atoms: "15" });
    expect(await first.audit()).toMatchObject({ ok: true });
  } finally {
    primary.server.stop(true);
    backup.server.stop(true);
    await runtime.close();
  }
});
