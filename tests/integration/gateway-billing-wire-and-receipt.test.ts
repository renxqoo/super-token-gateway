import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { db, internalCall, makeConfig, registerGatewayFixture } from "./gateway-fixture.ts";
import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";

registerGatewayFixture();
const atoms = (numerator: string) => ({ numerator, denominator: "1" });

test("property: Messages premium attributes require explicitly matched prices on both sides", () =>
  withGateway(
    async ({
      configure,
      channelFor,
      addPrice,
      addRoute,
      send,
      ledger,
      wire,
      runtime,
      supplier,
    }) => {
      const ceilings = { input_tokens: "1024", output_tokens: "64" };
      const sell = await addPrice(
        "CUSTOMER",
        { input_tokens: atoms("2"), output_tokens: atoms("3") },
        ceilings,
      );
      const buy = await addPrice(
        "SUPPLIER",
        { input_tokens: atoms("1"), output_tokens: atoms("2") },
        ceilings,
      );
      const model = "metered-message-options";
      const channel = await channelFor("anthropic");
      await addRoute(model, "messages", channel, sell, buy, {
        reconciliation_response_id_header: "x-mock-request-id",
      });
      const request = (options: object, content = "OK") =>
        send("messages", {
          model,
          max_tokens: 16,
          messages: [{ role: "user", content }],
          ...options,
        });
      const baseline = await request({ speed: "standard", inference_geo: "global" });
      expect(baseline.status).toBe(200);
      expect(await ledger(baseline.id)).toMatchObject({
        customer_debit: "32",
        supplier_debit: "18",
      });
      const implicit = await request({});
      expect(implicit.status).toBe(200);
      const capped = (await ledger(baseline.id))!;
      const ordinary = (await ledger(implicit.id))!;
      expect(BigInt(capped.customer_hold) - BigInt(ordinary.customer_hold)).toBeLessThanOrEqual(
        100n,
      );
      expect(BigInt(capped.supplier_hold) - BigInt(ordinary.supplier_hold)).toBeLessThanOrEqual(
        50n,
      );
      for (const options of [{ inference_geo: "us" }, { speed: "fast" }]) {
        const before = wire.length;
        const rejected = await request(options);
        expect(rejected.status, JSON.stringify(rejected.body)).toBe(422);
        expect(await ledger(rejected.id)).toBeUndefined();
        expect(wire.length).toBe(before);
      }
      for (const side of ["CUSTOMER", "SUPPLIER"]) {
        for (const [attrs, numerator, denominator] of [
          [{ inference_geo: "us" }, "11", "10"],
          [{ speed: "fast" }, "2", "1"],
        ] as const) {
          await configure("PUT", "pricing-modifiers", {
            id: crypto.randomUUID(),
            layer: "PRODUCT",
            kind: "MULTIPLIER",
            stacking: "MULTIPLY",
            priority: 1,
            multiplier_numerator: numerator,
            multiplier_denominator: denominator,
            match: { side, model, attrs },
          });
        }
      }
      for (const [options, customer_debit, supplier_debit] of [
        [{ inference_geo: "us" }, "36", "20"],
        [{ speed: "fast" }, "64", "36"],
        [{ inference_geo: "us", speed: "fast" }, "71", "40"],
      ] as const) {
        const result = await request(options);
        expect(result.status, JSON.stringify(result.body)).toBe(200);
        expect(wire.at(-1)).toMatchObject(options);
        expect(await ledger(result.id)).toMatchObject({ customer_debit, supplier_debit });
      }
      for (const content of ["unexpected-premium", "conflicting-speed"]) {
        const streaming = content === "conflicting-speed";
        const unknown = await request(streaming ? { stream: true } : {}, content);
        if (streaming) {
          expect(unknown.status).toBe(200);
          expect(unknown.body).toContain("upstream_fee_unconfirmed");
          const [diagnostic] =
            await db`SELECT details FROM public.inference_attempt_diagnostics WHERE request_id = ${unknown.id}`;
          expect(diagnostic?.details.upstream_pricing_attributes).toMatchObject({
            speed: "!conflict",
          });
        } else expect(unknown.status, JSON.stringify(unknown.body)).toBe(502);
        expect(await ledger(unknown.id)).toMatchObject({
          state: "UNKNOWN",
          customer_debit: null,
          supplier_debit: null,
        });
        const waiting = (await ledger(unknown.id))!;
        await configure("POST", "reconciliation/receipts", {
          receipts: [
            {
              request_id: unknown.id,
              attempt_id: waiting.attempt,
              account_id: supplier.id,
              channel_id: channel.id,
              currency: "USD",
              provider_request_id: waiting.provider_request,
              evidence_ref: "mismatched-options-supplier-cost-" + content,
              verdict: "FINAL",
              supplier_cost_atoms: "20",
              customer_usage: { input_tokens: "10", output_tokens: "4" },
            },
          ],
        });
        await runtime.ledger.processReconciliation(5);
        expect(await ledger(unknown.id)).toMatchObject({ state: "UNKNOWN", customer_debit: null });
      }
    },
  ));

type Rate = { numerator: string; denominator: string };
type RateTable = Record<string, Rate>;
type Ceilings = Record<string, string>;
type Matrix = { matrix: { match: Record<string, string>; rates: RateTable }[] };
type Entry = { id: string; key: string };
async function withGateway(
  run: (fixture: Awaited<ReturnType<typeof createFixture>>) => Promise<void>,
) {
  const wire: Record<string, unknown>[] = [];
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (req.method === "GET") return Response.json({ data: [] });
      const body = await req.json();
      const path = new URL(req.url).pathname;
      wire.push(body);
      if (path.endsWith("/images/generations")) {
        return Response.json({ data: [{ b64_json: "AA==" }], created: 1 });
      }
      const providerId = crypto.randomUUID();
      if (path.endsWith("/responses")) {
        const calls = [0, 1].map((index) => ({
          id: "ci_" + index,
          type: "code_interpreter_call",
          container_id: body.input === "Separate containers" ? "cntr_" + index : "cntr_shared",
          status: body.input === "Pending containers" ? "in_progress" : "completed",
        }));
        const answer = {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "ok" }],
        };
        const response = {
          id: providerId,
          object: "response",
          status: "completed",
          output: [...calls, answer],
          usage: { input_tokens: 10, output_tokens: 4 },
        };
        const headers = { "x-mock-request-id": providerId };
        if (!body.stream) return Response.json(response, { headers });
        const frames = [
          ...calls.map((item, output_index) => ({
            type:
              item.status === "completed"
                ? "response.output_item.done"
                : "response.output_item.added",
            item,
            output_index,
          })),
          { type: "response.completed", response: { ...response, output: [calls[0], answer] } },
        ];
        return new Response(
          frames
            .map((frame) => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`)
            .join(""),
          { headers: { ...headers, "content-type": "text/event-stream" } },
        );
      }
      const text = body.messages[0].content;
      if (path.endsWith("/messages")) {
        if (text === "conflicting-speed" && body.stream) {
          const frames = [
            {
              type: "message_start",
              message: {
                id: providerId,
                type: "message",
                role: "assistant",
                model: body.model,
                content: [],
                usage: { input_tokens: 10, output_tokens: 0, speed: "fast" },
              },
              usage: { input_tokens: 10 },
            },
            { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
            { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
            { type: "content_block_stop", index: 0 },
            {
              type: "message_delta",
              delta: { stop_reason: "end_turn" },
              usage: { output_tokens: 4, speed: "standard" },
            },
            { type: "message_stop" },
          ];
          return new Response(
            frames
              .map((frame) => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`)
              .join(""),
            {
              headers: { "content-type": "text/event-stream", "x-mock-request-id": providerId },
            },
          );
        }
        const usage = {
          input_tokens: 10,
          output_tokens: 4,
          ...(body.speed && { speed: body.speed }),
          ...(body.inference_geo && { inference_geo: body.inference_geo }),
          ...(text === "unexpected-premium" && { inference_geo: "us" }),
          cache_creation_input_tokens: 8,
          cache_creation: { ephemeral_5m_input_tokens: 3, ephemeral_1h_input_tokens: 5 },
          ...(Array.isArray(body.tools) && {
            server_tool_use: { web_search_requests: Number(body.tools[0].max_uses) },
          }),
        };
        return Response.json(
          {
            id: providerId,
            type: "message",
            role: "assistant",
            model: body.model,
            content: [{ type: "text", text: "OK" }],
            stop_reason: "end_turn",
            stop_sequence: null,
            ...((text === "OK" || text === "unexpected-premium") && { usage }),
          },
          { headers: { "x-mock-request-id": providerId } },
        );
      }
      if (path.endsWith("/chat/completions")) {
        return Response.json({
          id: providerId,
          model: body.model,
          service_tier:
            text === "actual flex"
              ? "flex"
              : body.service_tier === "priority"
                ? "default"
                : "priority",
          choices: [
            { index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
        });
      }
      return new Response(null, { status: 404 });
    },
  });
  const runtime = createGatewayRuntime({
    config: makeConfig({ streamEstimatedSettlement: false }),
    db,
  });
  try {
    await runtime.start();
    await run(await createFixture(runtime, upstream.url.origin, wire));
  } finally {
    await runtime.close();
    upstream.stop(true);
  }
}

async function createFixture(
  runtime: ReturnType<typeof createGatewayRuntime>,
  baseUrl: string,
  wire: Record<string, unknown>[],
) {
  const configure = async (method: string, path: string, body: object) => {
    const outcome = await internalCall(runtime.internalApp, method, "/internal/v1/" + path, body);
    expect([200, 201], method + " " + path + " " + JSON.stringify(outcome.data)).toContain(
      outcome.status,
    );
    return outcome.data as Entry;
  };
  const billing = await configure("PUT", "billing-accounts", { name: "funding-audit" });
  await configure("POST", "wallets/" + billing.id + "/credits", {
    currency: "USD",
    amount_atoms: "1000000",
    external_ref: "client-fund",
    kind: "CASH",
  });
  const key = await configure("PUT", "api-keys", { billing_account_id: billing.id, name: "audit" });
  const supplier = await configure("PUT", "upstream-accounts", {
    name: `funding-audit-${crypto.randomUUID()}`,
  });
  await configure("POST", "upstream-accounts/" + supplier.id + "/recharges", {
    currency: "USD",
    external_ref: "sup-fund",
    amount_atoms: "1000000",
  });
  const channelFor = (provider: string) =>
    configure("PUT", "channels", {
      account_id: supplier.id,
      name: "audit-" + provider,
      adapter_version_id: builtinAdapterVersionId(provider),
      base_url: baseUrl,
      api_key: "fixture",
    });
  const addPrice = (side: string, rates: RateTable, ceilings: Ceilings, spec?: Matrix) =>
    configure("POST", "prices", {
      side,
      currency: "USD",
      rates,
      ceilings,
      ...(spec && { pricing_spec: spec }),
    });
  const addRoute = async (
    name: string,
    op: string,
    channel: Entry,
    charge: Entry,
    cost: Entry,
    adapter_overrides?: object,
  ) => {
    await configure("PUT", "models", { name, operations: [op], max_output_tokens: 64 });
    return configure("PUT", "routes", {
      model_name: name,
      channel_id: channel.id,
      upstream_model: "provider-" + name,
      operation_allowlist: [op],
      billing_price_id: charge.id,
      cost_version_id: cost.id,
      ...(adapter_overrides && { adapter_overrides }),
    });
  };
  const send = async (path: string, body: object) => {
    const response = await runtime.publicApp.fetch(
      new Request("http://gateway.local/v1/" + path, {
        method: "POST",
        headers: { authorization: "Bearer " + key.key, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    const requestId = response.headers.get("x-request-id");
    const streamed = response.headers.get("content-type")?.includes("text/event-stream");
    return {
      id: requestId,
      status: response.status,
      body: streamed ? await response.text() : await response.json(),
    };
  };
  const ledger = async (id: string | null) => {
    const [row] =
      await db`SELECT h.state, h.held_atoms::text AS customer_hold, h.supplier_holds, b.customer_atoms::text AS customer_debit, b.supplier_cost_atoms::text AS supplier_debit, b.usage, b.pricing_snapshot FROM public.billing_holds h LEFT JOIN public.billing_charges b USING (request_id) WHERE h.request_id = ${id}`;
    return (
      row && {
        state: row.state,
        customer_hold: row.customer_hold,
        supplier_hold: row.supplier_holds[0].held_atoms,
        supplier_state: row.supplier_holds[0].state,
        attempt: row.supplier_holds[0].attempt_id,
        provider_request: row.supplier_holds[0].provider_request_id,
        customer_debit: row.customer_debit,
        supplier_debit: row.supplier_debit,
        usage: row.usage,
        matrix: [
          row.pricing_snapshot?.customer?.matched_matrix_index,
          row.pricing_snapshot?.supplier?.matched_matrix_index,
        ],
      }
    );
  };

  const interpreterRoute = async (model: string, supplierRate: string, overrides?: object) => {
    const channel = await channelFor("openai");
    const ceilings = { input_tokens: "1024", output_tokens: "64", code_interpreter_sessions: "5" };
    const rates = (price: string) => ({
      input_tokens: atoms("1"),
      output_tokens: atoms("1"),
      code_interpreter_sessions: atoms(price),
    });
    const sell = await addPrice("CUSTOMER", rates("10"), ceilings);
    const buy = await addPrice("SUPPLIER", rates(supplierRate), ceilings);
    await addRoute(model, "responses", channel, sell, buy, overrides);
    const run = (input: string, stream: boolean, max_tool_calls = 2) =>
      send("responses", {
        model,
        input,
        stream,
        max_output_tokens: 16,
        max_tool_calls,
        tools: [{ type: "code_interpreter", container: { type: "auto" } }],
      });
    return { channel, run };
  };

  return {
    runtime,
    configure,
    channelFor,
    addPrice,
    addRoute,
    send,
    ledger,
    wire,
    supplier,
    interpreterRoute,
  };
}

test("property: token-only premium matrix pricing preserves each fixed hosted search fee", () =>
  withGateway(async ({ channelFor, addPrice, addRoute, send, ledger }) => {
    const ceilings = { input_tokens: "1024", output_tokens: "64", web_search_calls: "5" };
    const match = { speed: "fast", inference_geo: "us" };
    const sell = await addPrice(
      "CUSTOMER",
      { input_tokens: atoms("2"), output_tokens: atoms("3"), web_search_calls: atoms("150") },
      ceilings,
      {
        matrix: [
          {
            match,
            rates: {
              input_tokens: { numerator: "22", denominator: "5" },
              output_tokens: { numerator: "33", denominator: "5" },
            },
          },
        ],
      },
    );
    const buy = await addPrice(
      "SUPPLIER",
      { input_tokens: atoms("1"), output_tokens: atoms("2"), web_search_calls: atoms("100") },
      ceilings,
      {
        matrix: [
          {
            match,
            rates: {
              input_tokens: { numerator: "11", denominator: "5" },
              output_tokens: { numerator: "22", denominator: "5" },
            },
          },
        ],
      },
    );
    const model = "token-only-premium";
    await addRoute(model, "messages", await channelFor("anthropic"), sell, buy);
    for (const max_uses of [1, 3, 5]) {
      const response = await send("messages", {
        ...match,
        model,
        max_tokens: 16,
        messages: [{ role: "user", content: "OK" }],
        tools: [{ name: "web_search", type: "web_search_20250305", max_uses }],
      });
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expect(await ledger(response.id)).toMatchObject({
        customer_debit: String(71 + 150 * max_uses),
        supplier_debit: String(40 + 100 * max_uses),
      });
    }
  }));

test("property: a shortened Responses terminal snapshot preserves both debits per distinct completed container", () =>
  withGateway(async ({ interpreterRoute, ledger }) => {
    const { run } = await interpreterRoute("tool-container-stream", "6");
    for (const [input, sessions, debit, cost] of [
      ["Shared container", "1", "24", "20"],
      ["Separate containers", "2", "34", "26"],
    ] as const) {
      const result = await run(input, true);
      expect(result.status, JSON.stringify(result.body)).toBe(200);
      expect(result.body).toContain("response.completed");
      expect(result.body).toContain("ci_1");
      expect(await ledger(result.id), input).toMatchObject({
        state: "SETTLED",
        supplier_state: "SETTLED",
        customer_debit: debit,
        supplier_debit: cost,
        usage: { code_interpreter_sessions: sessions },
      });
    }
  }));

test("property: unconfirmed Responses containers without a session count leave both debits pending", () =>
  withGateway(async ({ interpreterRoute, ledger }) => {
    const { run } = await interpreterRoute("tool-container-pending", "10");
    for (const stream of [false, true]) {
      const result = await run("Pending containers", stream);
      expect(JSON.stringify(result.body)).toContain("invalid_upstream_usage");
      expect(await ledger(result.id)).toMatchObject({
        state: "UNKNOWN",
        customer_debit: null,
        supplier_debit: null,
      });
    }
  }));

test("property: a supplier receipt cannot debit the customer after Responses exceeded the sent tool call limit", () =>
  withGateway(async ({ configure, runtime, interpreterRoute, ledger, supplier }) => {
    const { run, channel } = await interpreterRoute("tool-limit-receipt", "10", {
      reconciliation_response_id_header: "x-mock-request-id",
    });
    const valid = await run("Run the job", false, 2);
    expect(valid.status, JSON.stringify(valid.body)).toBe(200);
    expect(await ledger(valid.id)).toMatchObject({ customer_debit: "24", supplier_debit: "24" });
    const over = await run("Run the job", false, 1);
    expect(over.status, JSON.stringify(over.body)).toBe(502);
    const waiting = (await ledger(over.id))!;
    expect(waiting).toMatchObject({ state: "UNKNOWN", customer_debit: null });
    await configure("POST", "reconciliation/receipts", {
      receipts: [
        {
          request_id: over.id,
          attempt_id: waiting.attempt,
          account_id: supplier.id,
          channel_id: channel.id,
          currency: "USD",
          provider_request_id: waiting.provider_request,
          evidence_ref: "tool-limit-actual-cost",
          verdict: "FINAL",
          supplier_cost_atoms: "24",
          customer_usage: {
            input_tokens: "10",
            output_tokens: "4",
            code_interpreter_sessions: "1",
          },
        },
      ],
    });
    await runtime.ledger.processReconciliation(5);
    expect(await ledger(over.id)).toMatchObject({ state: "UNKNOWN", customer_debit: null });
  }));

test("property: an undelivered cache response requires review before verified TTL usage settles at the online price", () =>
  withGateway(
    async ({ runtime, configure, channelFor, addPrice, addRoute, send, ledger, supplier }) => {
      const anth = await channelFor("anthropic");
      const baseCeilings = { input_tokens: "128", output_tokens: "64" };
      const agg = await addPrice(
        "CUSTOMER",
        { input_tokens: atoms("2"), output_tokens: atoms("3"), cache_write_tokens: atoms("5") },
        { ...baseCeilings, cache_write_tokens: "128" },
      );
      const ttl = await addPrice(
        "SUPPLIER",
        {
          input_tokens: atoms("1"),
          output_tokens: atoms("1"),
          cache_write_5m_tokens: atoms("3"),
          cache_write_1h_tokens: atoms("4"),
        },
        { ...baseCeilings, cache_write_5m_tokens: "128", cache_write_1h_tokens: "128" },
      );
      await addRoute("audit-cache", "messages", anth, agg, ttl, {
        reconciliation_response_id_header: "x-mock-request-id",
      });
      const messages = (content: string) =>
        send("messages", {
          model: "audit-cache",
          max_tokens: 16,
          messages: [{ role: "user", content }],
        });
      const normal = await messages("OK");
      expect(normal.status, JSON.stringify(normal.body)).toBe(200);
      expect(await ledger(normal.id)).toMatchObject({ customer_debit: "72", supplier_debit: "43" });
      const complete = {
        input_tokens: "10",
        output_tokens: "4",
        cache_write_5m_tokens: "3",
        cache_write_1h_tokens: "5",
      };
      for (const [variant, customer_usage] of [
        ["omitted_cache", { input_tokens: "10", output_tokens: "4" }],
        ["over_output", { ...complete, output_tokens: "17" }],
        ["unrequested_tool", { ...complete, web_search_calls: "1" }],
        ["cache-folded", complete],
      ] as const) {
        const incomplete = await messages(variant);
        expect(incomplete.status, JSON.stringify(incomplete.body)).toBe(502);
        const before = await ledger(incomplete.id);
        expect(before).toMatchObject({ state: "UNKNOWN", supplier_state: "UNKNOWN" });
        await configure("POST", "reconciliation/receipts", {
          receipts: [
            {
              request_id: incomplete.id,
              attempt_id: before!.attempt,
              account_id: supplier.id,
              channel_id: anth.id,
              currency: "USD",
              provider_request_id: before!.provider_request,
              evidence_ref: variant,
              verdict: "FINAL",
              supplier_cost_atoms: "43",
              customer_usage,
            },
          ],
        });
        await runtime.ledger.processReconciliation(5);
        expect(await ledger(incomplete.id), variant).toMatchObject({
          state: "UNKNOWN",
          customer_debit: null,
          supplier_state: "SETTLED",
        });
        const resolve = runtime.ledger.resolveRequest({
          request_id: incomplete.id!,
          action: "SETTLE",
          actor: "finance",
          reason: "verified delivery and cache split",
          usage: customer_usage,
          billing_price_id: String(agg.id),
          supplier_cost_atoms: "43",
        });
        if (variant === "cache-folded") {
          await resolve;
          expect(await ledger(incomplete.id)).toMatchObject({
            state: "SETTLED",
            customer_debit: "72",
            supplier_debit: "43",
          });
        } else {
          await expect(resolve).rejects.toMatchObject({ code: "reconcile_required_conflict" });
          expect(await ledger(incomplete.id)).toMatchObject({
            state: "UNKNOWN",
            customer_debit: null,
          });
        }
      }
    },
  ));

test("property: the supplier reserves and settles by the dispatched image quality", () =>
  withGateway(async ({ channelFor, addPrice, addRoute, send, ledger, wire }) => {
    const oai = await channelFor("openai");
    const matrix = (standard: string, hd: string) => ({
      matrix: [
        { match: { quality: "standard" }, rates: { images: atoms(standard) } },
        { match: { quality: "hd" }, rates: { images: atoms(hd) } },
      ],
    });
    const sell = await addPrice("CUSTOMER", {}, { images: "1" }, matrix("4000", "8000"));
    const buy = await addPrice("SUPPLIER", {}, { images: "1" }, matrix("2000", "7000"));
    await addRoute("audit-image", "images", oai, sell, buy, {
      request_transforms: [{ op: "force_set", path: "quality", value: "hd" }],
    });
    const img = await send("images/generations", {
      model: "audit-image",
      prompt: "test",
      n: 1,
      quality: "standard",
    });
    expect(img.status).toBe(200);
    expect(wire.at(-1)).toMatchObject({ quality: "hd" });
    expect(await ledger(img.id)).toMatchObject({
      customer_hold: "4000",
      supplier_hold: "7000",
      customer_debit: "4000",
      supplier_debit: "7000",
      matrix: [0, 1],
    });
    await addRoute(
      "audit-image-drop",
      "images",
      oai,
      sell,
      await addPrice(
        "SUPPLIER",
        { images: atoms("5000") },
        { images: "1" },
        matrix("2000", "7000"),
      ),
      {
        request_transforms: [{ op: "drop", path: "quality" }],
      },
    );
    const dropped = await send("images/generations", {
      model: "audit-image-drop",
      n: 1,
      prompt: "test",
      quality: "hd",
    });
    expect(dropped.status, JSON.stringify(dropped.body)).toBe(200);
    expect(wire.at(-1)).not.toHaveProperty("quality");
    expect(await ledger(dropped.id)).toMatchObject({
      customer_debit: "8000",
      supplier_hold: "5000",
      supplier_debit: "5000",
    });

    await addRoute("audit-image-nested-selector", "images", oai, sell, buy, {
      request_transforms: [
        { op: "drop", path: "quality" },
        { op: "force_set", path: "options.tier", value: "hd" },
      ],
      pricing_attribute_paths: { quality: "options.tier" },
    });
    const nested = await send("images/generations", {
      model: "audit-image-nested-selector",
      n: 1,
      prompt: "test",
      quality: "standard",
    });
    expect(nested.status, JSON.stringify(nested.body)).toBe(200);
    expect(wire.at(-1)).toMatchObject({ options: { tier: "hd" } });
    expect(await ledger(nested.id)).toMatchObject({
      customer_debit: "4000",
      supplier_hold: "7000",
      supplier_debit: "7000",
    });

    await addRoute("audit-image-quantity", "images", oai, sell, buy, {
      request_transforms: [{ op: "force_set", path: "n", value: 2 }],
    });
    const dispatched = wire.length;
    const inflated = await send("images/generations", {
      model: "audit-image-quantity",
      n: 1,
      prompt: "test",
      quality: "standard",
    });
    expect(inflated.status, JSON.stringify(inflated.body)).toBe(422);
    expect(wire.length).toBe(dispatched);
    expect(await ledger(inflated.id)).toBeUndefined();
  }));

test("property: an upstream tier upgrade or downgrade only changes the supplier debit within the frozen ceiling", () =>
  withGateway(async ({ configure, channelFor, addPrice, addRoute, send, ledger }) => {
    const ceilings = { input_tokens: "128", output_tokens: "64" };
    const sell = await addPrice(
      "CUSTOMER",
      { input_tokens: atoms("2"), output_tokens: atoms("3") },
      ceilings,
    );
    const buy = await addPrice(
      "SUPPLIER",
      { input_tokens: atoms("1"), output_tokens: atoms("2") },
      ceilings,
    );
    await addRoute("audit-tier", "chat", await channelFor("openai"), sell, buy);
    for (const side of ["CUSTOMER", "SUPPLIER"]) {
      await configure("PUT", "pricing-modifiers", {
        id: crypto.randomUUID(),
        layer: "PRODUCT",
        kind: "MULTIPLIER",
        stacking: "MULTIPLY",
        priority: 1,
        multiplier_numerator: "2",
        multiplier_denominator: "1",
        match: { side, model: "audit-tier", service_tier: "priority" },
      });
    }
    for (const [service_tier, content, supplier_debit, customer_debit] of [
      ["auto", "test", "36", "32"],
      ["priority", "test", "18", "64"],
      ["priority", "actual flex", "18", "64"],
    ] as const) {
      const response = await send("chat/completions", {
        model: "audit-tier",
        service_tier,
        max_tokens: 16,
        messages: [{ role: "user", content }],
      });
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      const entry = await ledger(response.id);
      expect(entry).toMatchObject({ customer_debit, supplier_debit });
      expect(BigInt(entry!.supplier_hold)).toBeGreaterThanOrEqual(36n);
    }
  }));
