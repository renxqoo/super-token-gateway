import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { db, internalCall, makeConfig, registerGatewayFixture } from "./gateway-fixture.ts";

registerGatewayFixture();

type RequestOptions = {
  models?: string[];
  tools?: unknown[];
  contextFallback?: string;
  maxTokens?: number | null;
};

async function withInputReservation(
  scenario: string,
  run: (fixture: {
    gateway: ReturnType<typeof createGatewayRuntime>;
    sent: Record<string, unknown>[];
    send: (
      path: string,
      model: string,
      content: unknown,
      options?: RequestOptions,
    ) => Promise<Response>;
  }) => Promise<void>,
) {
  const sent: Record<string, unknown>[] = [];
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method === "GET") return Response.json({ data: [{ id: "fixture" }] });
      const body = (await request.json()) as Record<string, unknown>;
      sent.push(body);
      const input =
        body.model === "windowed" || body.model === "window-fit"
          ? 119800
          : body.model === "measured"
            ? 17800
            : 40;
      return Response.json({
        id: "msg_test",
        type: "message",
        role: "assistant",
        model: body.model,
        content: [{ type: "text", text: "OK" }],
        stop_reason: "end_turn",
        stop_sequence: null,
        ...(body.model === "estimate" ? {} : { usage: { input_tokens: input, output_tokens: 3 } }),
      });
    },
  });
  const gateway = createGatewayRuntime({
    config: makeConfig({ streamEstimatedSettlement: true }),
    db,
  });
  try {
    await gateway.start();
    const configure = async (method: string, path: string, body: object) => {
      const result = await internalCall(gateway.internalApp, method, "/internal/v1/" + path, body);
      expect([200, 201], JSON.stringify(result.data)).toContain(result.status);
      return result.data;
    };
    const customer = await configure("PUT", "billing-accounts", {
      name: "input-policy-" + scenario,
    });
    await gateway.ledger.creditWallet({
      billing_account_id: String(customer.id),
      currency: "USD",
      amount_atoms: "5000000",
      external_ref: "input-wallet",
      kind: "CASH",
    });
    const supplier = await configure("PUT", "upstream-accounts", {
      name: "input-policy-" + scenario,
    });
    await gateway.ledger.rechargeSupplier({
      account_id: String(supplier.id),
      currency: "USD",
      amount_atoms: "5000000",
      external_ref: "input-supplier",
    });
    const key = await configure("PUT", "api-keys", {
      billing_account_id: customer.id,
      name: "input-policy-" + scenario,
    });
    const channel = await configure("PUT", "channels", {
      account_id: supplier.id,
      adapter_version_id: builtinAdapterVersionId("anthropic"),
      name: "input-policy-" + scenario,
      base_url: upstream.url.origin,
      api_key: "fixture",
    });
    const windowed = scenario === "windowed" || scenario === "window-fit";
    const outputLimit = windowed ? 32768 : 64;
    const createPrice = (side: string, ceiling: string) =>
      configure("POST", "prices", {
        side,
        currency: "USD",
        rates: {
          input_tokens: { numerator: "2", denominator: "1" },
          output_tokens: { numerator: "3", denominator: "1" },
        },
        ceilings: { input_tokens: ceiling, output_tokens: String(outputLimit) },
      });
    const long = scenario !== "short";
    const inputLimit = windowed ? "1000000" : long ? "100000" : "5000";
    const customerPrice = await createPrice("CUSTOMER", inputLimit);
    const cases: [string, string, number | null][] = windowed
      ? [[scenario, inputLimit, 128000]]
      : long
        ? [[scenario, "32768", 20018]]
        : [
            ["input-low", "300", null],
            ["input-high", "5000", null],
            ["input-tiny", "1", null],
            ["short-context", "5000", 64],
          ];
    for (const [model, ceiling, contextLength] of cases) {
      const price = await createPrice("SUPPLIER", ceiling);
      await configure("PUT", "models", {
        name: model,
        operations: ["messages"],
        max_output_tokens: outputLimit,
        context_length: contextLength,
      });
      await configure("PUT", "routes", {
        model_name: model,
        channel_id: channel.id,
        upstream_model: long ? model : "fixture",
        operation_allowlist: ["messages"],
        billing_price_id: customerPrice.id,
        cost_version_id: price.id,
      });
    }
    const headers = { authorization: "Bearer " + key.key, "content-type": "application/json" };
    const send = async (
      path: string,
      model: string,
      content: unknown,
      { models, tools, contextFallback, maxTokens = 18 }: RequestOptions = {},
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
            ...(!path && maxTokens !== null ? { max_tokens: maxTokens } : {}),
            messages: [{ role: "user", content }],
          }),
        }),
      );
    await run({ gateway, sent, send });
  } finally {
    await gateway.close();
    await upstream.stop(true);
  }
}

test("symptom: visible text beyond the price ceiling is dispatched when the estimate is too large or the request includes an image", () =>
  withInputReservation("short", async ({ gateway, sent, send }) => {
    const text = "Write a concise summary of this passage. ".repeat(46);
    const image = {
      type: "image",
      source: {
        type: "base64",
        media_type: "image/png",
        data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAHnOcQAAAAABJRU5ErkJggg==",
      },
    };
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
    const deniedTool = await send("", "input-low", "OK", {
      tools: [
        {
          name: "lookup",
          input_schema: {
            type: "object",
            properties: { ["field_" + "a".repeat(2000)]: { type: "string" } },
          },
        },
      ],
    });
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
    const fallback = await send("", "input-low", text, { models: ["input-low", "input-high"] });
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
    const contextFallback = await send("", "short-context", text, {
      contextFallback: "input-high",
    });
    expect(contextFallback.status, await contextFallback.text()).toBe(200);
    expect(contextFallback.headers.get("x-gateway-routed-model")).toBe("input-high");
    expect(contextFallback.headers.get("x-gateway-fallback-reason")).toBe(
      "context_window_exceeded",
    );
    expect(sent).toHaveLength(7);
  }));

test.each(["measured", "estimate"])(
  "property: long text distinguishes context, customer and supplier budgets and %s settlement",
  (model) =>
    withInputReservation(model, async ({ gateway, sent, send }) => {
      for (const [character, length, wire, held] of [
        ["a", 80000, 80238, "160530"],
        ["汉", 13333, 40237, "80528"],
      ] as const) {
        const before = sent.length;
        const text = character.repeat(length);
        const response = await send("", model, text);
        expect(response.status, await response.text()).toBe(200);
        expect(sent).toHaveLength(before + 1);
        const id = response.headers.get("x-request-id")!;
        const bill = await gateway.queries.getRequestBilling(id);
        const [attempt] =
          await db`SELECT details FROM public.inference_attempt_diagnostics WHERE request_id = ${id}`;
        expect(sent[before]?.messages).toEqual([{ role: "user", content: text }]);
        expect(bill.hold).toMatchObject({
          state: "SETTLED",
          heldAtoms: held,
          supplierHolds: [{ state: "SETTLED", held_atoms: "65590" }],
        });
        const actual = model === "measured";
        expect(bill.charge).toMatchObject({
          customerAtoms: actual ? "35609" : "40003",
          supplierCostAtoms: actual ? "35609" : "40003",
          usage: { input_tokens: actual ? "17800" : "20000", output_tokens: actual ? "3" : "1" },
        });
        expect(attempt?.details.billing_usage.source).toBe(actual ? "observed" : "estimated");
        expect(attempt?.details.settlement_estimate).toEqual(
          actual
            ? undefined
            : {
                input_tokens: {
                  method: "prepared_text",
                  initial: 20000,
                  limited: 20000,
                  fitted: "20000",
                },
                output_tokens: { method: "plaintext", initial: 1, limited: 1, fitted: "1" },
              },
        );
        expect(attempt?.details.input_reservation).toMatchObject({
          visible_tokens: 20000,
          context_length: 20018,
          context_input_tokens: 20000,
          context_output_tokens: 18,
          wire_text_estimate_tokens: wire,
        });
        expect(attempt?.details.reservation_policy).toMatchObject({
          customer_quote: {
            currency: "USD",
            amount_atoms: held,
            text_input_source: "wire",
            worst_case_usage: { input_tokens: String(wire), output_tokens: "18" },
          },
          supplier_quote: {
            currency: "USD",
            amount_atoms: "65590",
            text_input_source: "ceiling",
            worst_case_usage: { input_tokens: "32768", output_tokens: "18" },
          },
        });
        const over = await send("", model, text + character);
        expect(over.status, await over.clone().text()).toBe(400);
        expect((await over.json()).error.code).toBe("context_length_exceeded");
        expect(
          (await gateway.queries.getRequestBilling(over.headers.get("x-request-id")!)).hold,
        ).toBeNull();
        expect(sent).toHaveLength(before + 1);
      }
    }),
);

test("property: a 120k prompt releases both holds without dispatch when the final output cap exceeds the remaining 8k", () =>
  withInputReservation("windowed", async ({ gateway, sent, send }) => {
    const text = "a".repeat(480000);
    for (const [maxTokens, effective] of [
      [null, 16384],
      [8000, 8000],
      [8001, 8001],
    ] as const) {
      const label = JSON.stringify({ maxTokens, effective });
      const before = sent.length;
      const response = await send("", "windowed", text, { maxTokens });
      const id = response.headers.get("x-request-id")!;
      const bill = await gateway.queries.getRequestBilling(id);
      const [attempt] =
        await db`SELECT details FROM public.inference_attempt_diagnostics WHERE request_id = ${id}`;
      expect(attempt?.details.input_reservation, label).toMatchObject({
        context_length: 128000,
        context_input_tokens: 120000,
        context_output_tokens: effective,
      });
      if (effective === 8000) {
        expect(response.status, await response.text()).toBe(200);
        expect(sent, label).toHaveLength(before + 1);
        expect(sent[before]?.max_tokens, label).toBe(8000);
        expect(bill.hold?.state, label).toBe("SETTLED");
        expect(bill.charge?.customerAtoms, label).toBe("239609");
      } else {
        expect(response.status, label).toBe(400);
        expect((await response.json()).error.code, label).toBe("context_length_exceeded");
        expect(sent, label).toHaveLength(before);
        expect(bill.hold, label).toMatchObject({
          state: "RELEASED",
          supplierHolds: [{ state: "RELEASED" }],
        });
        expect(bill.charge, label).toBeNull();
      }
    }
  }));

test("symptom: a platform cost refusal dispatches upstream or presents as customer debt", () =>
  withInputReservation("risk", async ({ gateway, sent, send }) => {
    await db`INSERT INTO public.inference_risk_limits
      (scope, scope_id, currency, mode, max_exposure_atoms, max_request_atoms)
      VALUES ('PLATFORM', '*', 'USD', 'ENFORCE', 0, 0)`;
    try {
      const denied = await send("", "risk", "OK");
      expect(denied.status, await denied.clone().text()).toBe(503);
      expect((await denied.json()).error.code).toBe("risk_budget_exhausted");
      expect(sent).toHaveLength(0);
      const billing = await gateway.queries.getRequestBilling(denied.headers.get("x-request-id")!);
      expect(billing.hold).toBeNull();
      expect(billing.charge).toBeNull();
      await db`UPDATE public.inference_risk_limits SET mode = 'SHADOW' WHERE scope = 'PLATFORM'`;
      const accepted = await send("", "risk", "OK");
      expect(accepted.status, await accepted.clone().text()).toBe(200);
      expect(sent).toHaveLength(1);
    } finally {
      await db`DELETE FROM public.inference_risk_limits WHERE scope = 'PLATFORM'`;
    }
  }));

test("property: a published window rule fits only omitted limits, reserves both quotes and settles the measured usage", () =>
  withInputReservation("window-fit", async ({ gateway, sent, send }) => {
    const path = "/internal/v1/request-reservation-policy";
    const { data: current } = await internalCall(gateway.internalApp, "GET", path);
    const published = await internalCall(gateway.internalApp, "PUT", path, {
      expected_revision: current.revision,
      reason: "Windowed text pilot",
      dry_run: false,
      default_policy: current.default_policy,
      rules: [
        {
          id: crypto.randomUUID(),
          name: "window pilot",
          scope: { model: "window-fit" },
          policy: { mode: "REGULAR", trigger: "CUSTOMER", fit_omitted_output_to_context: true },
        },
      ],
    });
    expect(published.status, JSON.stringify(published.data)).toBe(200);
    const text = "a".repeat(480000);
    for (const [maxTokens, prompt] of [
      [8001, text],
      [null, "a".repeat(127489 * 4)],
    ] as const) {
      const rejected = await send("", "window-fit", prompt, { maxTokens });
      expect(rejected.status, await rejected.clone().text()).toBe(400);
      expect((await rejected.json()).error.code).toBe("context_length_exceeded");
      expect(
        (await gateway.queries.getRequestBilling(rejected.headers.get("x-request-id")!)).hold,
      ).toBeNull();
      expect(sent).toHaveLength(0);
    }
    const media = await send(
      "",
      "window-fit",
      [
        { type: "text", text },
        {
          type: "image",
          source: {
            type: "base64",
            media_type: "image/png",
            data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAHnOcQAAAAABJRU5ErkJggg==",
          },
        },
      ],
      { maxTokens: null },
    );
    expect(media.status, await media.clone().text()).toBe(400);
    expect((await media.json()).error.code).toBe("context_length_exceeded");
    expect(sent).toHaveLength(0);
    const accepted = await send("", "window-fit", text, { maxTokens: null });
    expect(accepted.status, await accepted.clone().text()).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.max_tokens).toBe(8000);
    const id = accepted.headers.get("x-request-id")!;
    const bill = await gateway.queries.getRequestBilling(id);
    expect(bill.charge?.customerAtoms).toBe("239609");
    const [attempt] =
      await db`SELECT details FROM public.inference_attempt_diagnostics WHERE request_id = ${id}`;
    expect(attempt?.details).toMatchObject({
      input_reservation: {
        context_length: 128000,
        context_input_tokens: 120000,
        context_output_tokens: 8000,
      },
      reservation_policy: {
        clamp_reasons: ["CONTEXT"],
        customer_quote: { worst_case_usage: { output_tokens: "8000" } },
        supplier_quote: { worst_case_usage: { output_tokens: "8000" } },
      },
    });
    const windowQuote = BigInt(attempt!.details.reservation_policy.supplier_quote.amount_atoms);
    const capped = await internalCall(gateway.internalApp, "PUT", "/internal/v1/models", {
      name: "window-fit",
      operations: ["messages"],
      max_output_tokens: 32768,
      context_length: 128000,
      adaptive_routing: {
        mode: "observe",
        execution_policy: "route",
        operations: ["messages"],
        first_content_target_ms: 250,
        supplier_reserve_limit: { currency: "USD", atoms: String(windowQuote - 9000n) },
      },
    });
    expect([200, 201], JSON.stringify(capped.data)).toContain(capped.status);
    const reduced = await send("", "window-fit", text, { maxTokens: null });
    expect(reduced.status, await reduced.text()).toBe(200);
    expect(sent).toHaveLength(2);
    expect(sent[1]?.max_tokens).toBe(5000);
    const [final] =
      await db`SELECT details FROM public.inference_attempt_diagnostics WHERE request_id = ${reduced.headers.get("x-request-id")}`;
    expect(final?.details.reservation_policy).toMatchObject({
      clamp_reasons: ["CONTEXT", "SUPPLIER_RESERVE_LIMIT"],
      supplier_quote: {
        amount_atoms: String(windowQuote - 9000n),
        worst_case_usage: { output_tokens: "5000" },
      },
    });
  }));
