import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { db, internalCall, makeConfig, registerGatewayFixture } from "./gateway-fixture.ts";

registerGatewayFixture();

test("symptom: visible text beyond the price ceiling is dispatched when the estimate is too large or the request includes an image", async () => {
  const sent: Record<string, unknown>[] = [];
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method === "GET") return Response.json({ data: [{ id: "fixture" }] });
      const body = (await request.json()) as Record<string, unknown>;
      sent.push(body);
      return Response.json({
        id: "msg_test",
        type: "message",
        role: "assistant",
        model: body.model,
        content: [{ type: "text", text: "OK" }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 40, output_tokens: 3 },
      });
    },
  });
  const gateway = createGatewayRuntime({ config: makeConfig(), db });
  try {
    await gateway.start();
    const configure = async (method: string, path: string, body: object) => {
      const result = await internalCall(gateway.internalApp, method, "/internal/v1/" + path, body);
      expect([200, 201], JSON.stringify(result.data)).toContain(result.status);
      return result.data;
    };
    const customer = await configure("PUT", "billing-accounts", { name: "input-policy" });
    await gateway.ledger.creditWallet({
      billing_account_id: String(customer.id),
      currency: "USD",
      amount_atoms: "5000000",
      external_ref: "input-wallet",
      kind: "CASH",
    });
    const supplier = await configure("PUT", "upstream-accounts", { name: "input-policy" });
    await gateway.ledger.rechargeSupplier({
      account_id: String(supplier.id),
      currency: "USD",
      amount_atoms: "5000000",
      external_ref: "input-supplier",
    });
    const key = await configure("PUT", "api-keys", {
      billing_account_id: customer.id,
      name: "input-policy",
    });
    const channel = await configure("PUT", "channels", {
      account_id: supplier.id,
      adapter_version_id: builtinAdapterVersionId("anthropic"),
      name: "input-policy",
      base_url: upstream.url.origin,
      api_key: "fixture",
    });
    const createPrice = (side: string, ceiling: string) =>
      configure("POST", "prices", {
        side,
        currency: "USD",
        rates: {
          input_tokens: { numerator: "2", denominator: "1" },
          output_tokens: { numerator: "3", denominator: "1" },
        },
        ceilings: { input_tokens: ceiling, output_tokens: "64" },
      });
    const customerPrice = await createPrice("CUSTOMER", "5000");
    for (const [model, ceiling, contextLength] of [
      ["input-low", "300", null],
      ["input-high", "5000", null],
      ["input-tiny", "1", null],
      ["short-context", "5000", 64],
    ] as const) {
      const price = await createPrice("SUPPLIER", ceiling);
      await configure("PUT", "models", {
        name: model,
        operations: ["messages"],
        max_output_tokens: 64,
        context_length: contextLength,
      });
      await configure("PUT", "routes", {
        model_name: model,
        channel_id: channel.id,
        upstream_model: "fixture",
        operation_allowlist: ["messages"],
        billing_price_id: customerPrice.id,
        cost_version_id: price.id,
      });
    }
    const text = "Write a concise summary of this passage. ".repeat(46);
    const image = {
      type: "image",
      source: {
        type: "base64",
        media_type: "image/png",
        data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAHnOcQAAAAABJRU5ErkJggg==",
      },
    };
    const headers = { authorization: "Bearer " + key.key, "content-type": "application/json" };
    const send = (
      path: string,
      model: string,
      content: unknown,
      models?: string[],
      tools?: unknown[],
      contextFallback?: string,
    ) =>
      gateway.publicApp.fetch(
        new Request("http://gateway.local/v1/messages" + path, {
          method: "POST",
          headers,
          body: JSON.stringify({
            model,
            ...(models ? { models } : {}),
            ...(tools ? { tools } : {}),
            ...(contextFallback ? { context_window_fallbacks: [contextFallback] } : {}),
            ...(!path ? { max_tokens: 18 } : {}),
            messages: [{ role: "user", content }],
          }),
        }),
      );
    const ok = await send("", "input-low", "OK");
    expect(ok.status, await ok.text()).toBe(200);
    expect(sent).toHaveLength(1);
    const mixed = [{ type: "text", text }, image];
    for (const payload of [text, mixed]) {
      const denied = await send("", "input-low", payload);
      expect(denied.status, await denied.clone().text()).toBe(422);
      expect((await denied.json()).error.code).toBe("billing_ceiling");
      const billing = await gateway.queries.getRequestBilling(denied.headers.get("x-request-id")!);
      expect(billing.hold).toBeNull();
      expect(billing.charge).toBeNull();
    }
    const deniedTool = await send("", "input-low", "OK", undefined, [
      {
        name: "lookup",
        input_schema: {
          type: "object",
          properties: { ["field_" + "a".repeat(2000)]: { type: "string" } },
        },
      },
    ]);
    expect(deniedTool.status, await deniedTool.clone().text()).toBe(422);
    expect((await deniedTool.json()).error.code).toBe("billing_ceiling");
    expect(sent).toHaveLength(1);
    const high = await send("", "input-high", mixed);
    expect(high.status, await high.text()).toBe(200);
    expect(sent).toHaveLength(2);
    expect(sent.at(-1)?.messages).toEqual([{ role: "user", content: mixed }]);
    const id = high.headers.get("x-request-id")!;
    const billing = await gateway.queries.getRequestBilling(id);
    expect(billing.hold?.supplierHolds[0]?.held_atoms).toBe("10054");
    const [attempt] =
      await db`SELECT details FROM public.inference_attempt_diagnostics WHERE request_id = ${id}`;
    expect(attempt?.details.input_reservation).toMatchObject({
      media_estimate_tokens: 256,
      supplier_price_ceiling: "5000",
    });
    const counted = await send("/count_tokens", "input-high", mixed);
    expect(counted.status).toBe(200);
    expect(counted.headers.get("x-gateway-token-count-source")).toBe("client-estimate");
    expect((await counted.json()).input_tokens).toBe(
      attempt?.details.input_reservation.visible_tokens + 256,
    );
    expect(sent).toHaveLength(2);
    const controls = [
      await send("", "input-tiny", "OK"),
      await send("", "input-tiny", [{ type: "text", text: "OK" }]),
    ];
    for (const control of controls) expect(control.status, await control.text()).toBe(200);
    expect(sent).toHaveLength(4);
    const fallback = await send("", "input-low", text, ["input-low", "input-high"]);
    expect(fallback.status, await fallback.text()).toBe(200);
    expect(fallback.headers.get("x-gateway-routed-model")).toBe("input-high");
    expect(sent).toHaveLength(5);
    const exactlyFits = await send("", "short-context", "a".repeat(46 * 4));
    const oversizedMedia = await send("", "short-context", [{ type: "text", text: "OK" }, image]);
    expect(oversizedMedia.status, await oversizedMedia.clone().text()).toBe(400);
    expect((await oversizedMedia.json()).error.code).toBe("context_length_exceeded");
    const oversizedBilling = await gateway.queries.getRequestBilling(
      oversizedMedia.headers.get("x-request-id")!,
    );
    expect(oversizedBilling.hold).toBeNull();
    expect(exactlyFits.status, await exactlyFits.text()).toBe(200);
    expect(sent).toHaveLength(6);
    const overContext = await send("", "short-context", "a".repeat(46 * 4 + 1));
    expect(overContext.status, await overContext.clone().text()).toBe(400);
    expect((await overContext.json()).error.code).toBe("context_length_exceeded");
    expect(
      (await gateway.queries.getRequestBilling(overContext.headers.get("x-request-id")!)).hold,
    ).toBeNull();
    expect(sent).toHaveLength(6);
    const contextFallback = await send(
      "",
      "short-context",
      text,
      undefined,
      undefined,
      "input-high",
    );
    expect(contextFallback.status, await contextFallback.text()).toBe(200);
    expect(contextFallback.headers.get("x-gateway-routed-model")).toBe("input-high");
    expect(contextFallback.headers.get("x-gateway-fallback-reason")).toBe(
      "context_window_exceeded",
    );
    expect(sent).toHaveLength(7);
  } finally {
    await gateway.close();
    await upstream.stop(true);
  }
});
