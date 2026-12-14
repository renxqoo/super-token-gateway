import { test, expect } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import conversations from "../fixtures/provider-billing/conversations.json";
import { waitFor } from "./adversarial-billing-fixture.ts";
import {
  db,
  fakeUpstream,
  internalCall,
  makeConfig,
  registerRoutingFixture,
} from "./smart-routing-fixture.ts";

registerRoutingFixture();

const scenarioBalances = {
  complete: "29862240000000000",
  grant: "9781350000000000",
  reduced: "24405600000000000",
  missing: "9781350000000000",
  expired: "30000000000000000",
} as const;
type Scenario = keyof typeof scenarioBalances;

function answer(stream: boolean, scenario: Scenario, id: string) {
  const usage =
    scenario === "missing"
      ? undefined
      : {
          prompt_tokens: 37292,
          completion_tokens: 1,
          total_tokens: 37293,
          ...(scenario === "complete" && {
            prompt_cache_hit_tokens: 37120,
            prompt_cache_miss_tokens: 172,
          }),
        };
  const message = { role: "assistant", content: "OK" };
  const base = { id, model: "deepseek-chat", created: 123 };
  if (!stream)
    return Response.json({
      ...base,
      object: "chat.completion",
      choices: [{ index: 0, message, finish_reason: "stop" }],
      usage,
    });
  const frames = [
    { choices: [{ index: 0, delta: message, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    ...(usage ? [{ choices: [], usage }] : []),
  ];
  const data = frames.map(
    (frame) =>
      "data: " + JSON.stringify({ ...base, object: "chat.completion.chunk", ...frame }) + "\n\n",
  );
  return new Response(data.join("") + "data: [DONE]\n\n", {
    headers: { "content-type": "text/event-stream" },
  });
}

async function configurePrepaidAccount(
  runtime: ReturnType<typeof createGatewayRuntime>,
  origin: string,
  kind: "CASH" | "GRANT",
) {
  const model = "p" + crypto.randomUUID().slice(0, 7);
  async function put(path: string, body: unknown) {
    const result = await internalCall(runtime.internalApp, "PUT", "/internal/v1/" + path, body);
    expect(result.status, JSON.stringify(result.data.error)).toBe(200);
    return result.data;
  }
  const account = await put("billing-accounts", {
    name: model,
    currency: "USD",
    tpm: 50000000,
    rpm: 10000,
  });
  const supplier = await put("upstream-accounts", { name: model });
  const billingAccountId = String(account.id);
  const accountId = String(supplier.id);
  await runtime.ledger.creditWallet({
    billing_account_id: billingAccountId,
    currency: "USD",
    amount_atoms: "30000000000000000",
    external_ref: model,
    kind,
  });
  await runtime.ledger.rechargeSupplier({
    account_id: accountId,
    currency: "CNY",
    amount_atoms: "10000000000000000000",
    external_ref: model,
  });
  const fixture = conversations.deepseek;
  const ceilings = { input_tokens: "200000", cached_input_tokens: "200000", output_tokens: "8192" };
  const customerPrice = await runtime.catalog.createPriceVersion({
    side: "CUSTOMER",
    currency: "USD",
    rates: fixture.customer_rates,
    ceilings,
  });
  const costPrice = await runtime.catalog.createPriceVersion({
    side: "SUPPLIER",
    currency: "CNY",
    rates: fixture.supplier_rates,
    ceilings,
  });
  const adapterVersionId = builtinAdapterVersionId("deepseek");
  const channel = await put("channels", {
    account_id: accountId,
    name: model,
    adapter_version_id: adapterVersionId,
    base_url: origin,
    api_key: "mock-only",
  });
  await put("models", { name: model, operations: ["chat"], max_output_tokens: 8192 });
  await put("routes", {
    channel_id: channel.id,
    model_name: model,
    upstream_model: "deepseek-chat",
    operation_allowlist: ["chat"],
    billing_price_id: customerPrice.id,
    cost_version_id: costPrice.id,
  });
  const key = await put("api-keys", { name: model, billing_account_id: billingAccountId });
  return { key: String(key.key), billingAccountId, model };
}

for (const transport of ["json", "sse"] as const) {
  test.each(Object.keys(scenarioBalances) as Scenario[])(
    transport +
      " with a USD 0.03 wallet and %s first call uses the committed balance to authorize the next 8192 tokens",
    async (scenario) => {
      const runtime = createGatewayRuntime({
        config: makeConfig({
          minClampedOutputTokens: 512,
          streamEstimatedSettlement: false,
        }),
        db,
        wasmExecutor: null,
      });
      const stream = transport === "sse";
      const bytes: number[] = [],
        caps: number[] = [];
      const upstream = fakeUpstream("continuity", {
        respond: async (request) => {
          const raw = await request.text();
          bytes.push(Buffer.byteLength(raw));
          caps.push(JSON.parse(raw).max_tokens);
          return answer(
            stream,
            bytes.length === 1 ? scenario : "complete",
            "chatcmpl-" + crypto.randomUUID(),
          );
        },
      });
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (req, s) =>
          runtime.fetchPublic(req, { getPeerAddress: () => s.requestIP(req)?.address }),
      });
      try {
        await runtime.start();
        const { key, model, billingAccountId } = await configurePrepaidAccount(
          runtime,
          upstream.url,
          scenario === "grant" ? "GRANT" : "CASH",
        );
        const multibyteChars = stream ? 3420 : 3459;
        const content = "é".repeat(multibyteChars) + "x".repeat(98304 - multibyteChars);
        async function send() {
          const response = await fetch(new URL("/v1/chat/completions", server.url), {
            method: "POST",
            headers: { "content-type": "application/json", authorization: "Bearer " + key },
            body: JSON.stringify({
              model,
              messages: [{ role: "user", content }],
              stream,
              max_tokens: 8192,
            }),
          });
          const body = await response.text();
          const id = response.headers.get("x-request-id")!;
          if (response.ok) {
            expect(body).toContain("OK");
            if (stream) expect(body.trimEnd()).toEndWith("data: [DONE]");
            await waitFor(
              async () =>
                (await runtime.queries.getRequestBilling(id)).hold?.deliveryWrite?.write_result ===
                "completed",
            );
          }
          return { id, status: response.status, body };
        }
        const first = await send();
        expect(first.status, first.body).toBe(200);
        if (scenario === "expired") {
          await db`UPDATE public.billing_holds SET customer_deadline_at=clock_timestamp() WHERE request_id=${first.id}`;
          await runtime.ledger.processReconciliation(20);
        }
        const before = await runtime.queries.getRequestBilling(first.id);
        expect(before.hold?.deliveryWrite?.original_held_atoms).toBe("20218650000000000");
        if (scenario === "complete")
          expect(before.charge).toMatchObject({
            customerAtoms: "137760000000000",
            supplierCostAtoms: "918400000000000",
            supplierCurrency: "CNY",
          });
        else expect(before.charge).toBeNull();
        const [wallet] =
          await db`SELECT available_atoms::text AS balance,reserved_atoms::text AS frozen FROM public.wallets WHERE billing_account_id=${billingAccountId}`;
        expect(wallet?.balance).toBe(scenarioBalances[scenario]);
        const blocked = scenario === "grant" || scenario === "missing";
        expect(wallet?.frozen).toBe(
          blocked ? "20218650000000000" : scenario === "reduced" ? "5594400000000000" : "0",
        );
        const second = await send();
        expect(second.status, second.body).toBe(blocked ? 402 : 200);
        expect(caps).toEqual(blocked ? [8192] : [8192, 8192]);
        expect(bytes[0]).toBe(101863);
        const after = await runtime.queries.getRequestBilling(second.id);
        if (blocked) {
          expect(JSON.parse(second.body)).toMatchObject({
            error: { code: "insufficient_balance" },
          });
          expect(after.hold).toBeNull();
        } else expect(after.charge?.customerAtoms).toBe("137760000000000");
        expect(await runtime.ledger.auditConservation()).toMatchObject({ ok: true });
      } finally {
        await server.stop(true);
        await runtime.close();
        await upstream.server.stop(true);
      }
    },
  );
}
