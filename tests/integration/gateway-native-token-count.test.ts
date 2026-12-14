import { expect, test } from "bun:test";
import { withBuiltinProviderFixture } from "./gateway-builtin-provider-fixture.ts";
import { db, internalCall, publishPlugins, registerGatewayFixture } from "./gateway-fixture.ts";

registerGatewayFixture();

test("property: configured native Token counting uses signed outbound content and bounds the selected route", () =>
  withBuiltinProviderFixture(
    async ({ runtime, addModel, addKey, key, requests }) => {
      const registered = await internalCall(runtime.internalApp, "PUT", "/internal/v1/plugins", {
        name: "fixture-native-count",
        version: "1",
        capability: "PROVIDER",
        kind: "DECLARATIVE",
        provider_config: {
          base_dialect: "openai_chat",
          usage_dialect: "openai",
          auth: { scheme: "query", param_name: "token" },
          endpoints: {
            default: { path: "/v1/chat/completions" },
            responses: { path: "/v1/responses" },
          },
          text_input_controls: { vendor_condensed: "boolean" },
          token_count: {
            chat: {
              path: "/v1/count",
              input_tokens_path: "result.total",
              timeout_ms: 100,
              request_transforms: [
                { op: "drop", path: "max_tokens" },
                { op: "drop", path: "max_completion_tokens" },
                { op: "drop", path: "stream" },
              ],
            },
          },
          request_rules: [
            {
              match: {
                operation: "messages",
                upstream_model: "native-healthy",
                fields: { temperature: 0.5 },
              },
              headers: { "X-Input-Mode": "charged" },
              body_transforms: [{ op: "force_set", path: "vendor_condensed", value: true }],
            },
          ],
        },
      });
      expect(registered.status, JSON.stringify(registered.data)).toBe(200);
      const adapterVersionId = String(registered.data.id);
      await publishPlugins(runtime, [[adapterVersionId, {}]]);
      function route(
        model: string,
        native: number | "invalid" | "timeout" | "redirect",
        priority = 10,
      ) {
        return {
          provider: "openai",
          upstreamModel: model,
          adapterVersionId,
          scenario: {},
          priority,
          respond: async (request: Request, body: Record<string, unknown>) => {
            const url = new URL(request.url);
            expect(url.searchParams.get("token")).toBe("fixture-upstream-key");
            const matched = model === "native-healthy" && body.temperature === 0.5;
            expect(request.headers.get("x-input-mode")).toBe(matched ? "charged" : null);
            expect(body.vendor_condensed).toBe(matched ? true : undefined);
            if (url.pathname.endsWith("/count")) {
              expect(body.max_tokens).toBeUndefined();
              expect(body.stream).toBeUndefined();
              expect(body.max_completion_tokens).toBeUndefined();
              const [system, user] = body.messages as Array<{ role: string; content: unknown[] }>;
              expect(system).toEqual({
                role: "system",
                content: [{ type: "text", text: "System instructions" }],
              });
              expect(user?.role).toBe("user");
              expect(user?.content[0]).toEqual({ type: "text", text: "Hello" });
              expect(body.tools).toMatchObject([
                { type: "function", function: { name: "lookup" } },
              ]);
              if (native === "timeout") {
                await new Promise<void>((resolve) => setTimeout(resolve, 250));
              }
              if (native === "redirect")
                return new Response(null, {
                  status: 307,
                  headers: { location: "/openai/v1/chat/completions" },
                });
              return new Response(
                native === "invalid"
                  ? '{"result":{"total":600.000000000000000001}}'
                  : JSON.stringify({ result: { total: native } }),
                { headers: { "content-type": "application/json" } },
              );
            }
            return Response.json({
              model,
              choices: [
                { index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" },
              ],
              usage: { prompt_tokens: 10, completion_tokens: 2 },
            });
          },
        };
      }
      const requestBody = {
        max_tokens: 8,
        temperature: 0.5,
        system: "System instructions",
        messages: [{ role: "user", content: "Hello" }],
        tools: [{ name: "lookup", input_schema: { type: "object", properties: {} } }],
      };
      const call = (
        model: string,
        path = "/v1/messages",
        fields: Record<string, unknown> = {},
        apiKey = key,
        idempotencyKey?: string,
      ) =>
        runtime.publicApp.fetch(
          new Request(`http://gateway.local${path}`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${apiKey}`,
              "content-type": "application/json",
              ...(idempotencyKey && { "idempotency-key": idempotencyKey }),
            },
            body: JSON.stringify({ model, ...requestBody, ...fields }),
          }),
        );
      await addModel("count-one-route", [route("native-healthy", 800)], ["messages"]);
      const count = await call("count-one-route", "/v1/messages/count_tokens");
      expect(count.status, await count.clone().text()).toBe(200);
      expect(count.headers.get("x-gateway-token-count-source")).toBe("upstream-native");
      expect((await count.json()).input_tokens).toBe(800);
      expect(requests.map(({ path }) => path)).toEqual(["/openai/v1/count"]);

      const idempotencyKey = crypto.randomUUID();
      const generated = await call("count-one-route", "/v1/messages", {}, key, idempotencyKey);
      expect(generated.status, await generated.clone().text()).toBe(200);
      const [charge] = await db`SELECT h.held_atoms::text AS held, b.customer_atoms::text AS charged
      FROM public.billing_holds h JOIN public.billing_charges b USING (request_id)
      WHERE h.request_id = ${generated.headers.get("x-request-id")}`;
      expect(charge!.held).toBe("1624");
      expect(charge!.charged).toBe("26");
      expect(requests.map(({ path }) => path)).toEqual([
        "/openai/v1/count",
        "/openai/v1/count",
        "/openai/v1/chat/completions",
      ]);
      const beforeReplay = requests.length;
      const repeated = await call("count-one-route", "/v1/messages", {}, key, idempotencyKey);
      expect(repeated.status).toBe(409);
      expect(requests.length).toBe(beforeReplay);

      for (const fallback of ["invalid", "timeout", "redirect"] as const) {
        const name = `count-${fallback}`;
        const start = requests.length;
        await addModel(name, [route(name, fallback)], ["messages"]);
        const response = await call(name, "/v1/messages/count_tokens");
        expect(response.status, await response.clone().text()).toBe(200);
        expect(response.headers.get("x-gateway-token-count-source")).toBe("client-estimate");
        expect((await response.json()).input_tokens).toBeLessThan(800);
        expect(requests.slice(start).map(({ path }) => path)).toEqual(["/openai/v1/count"]);
        const sent = await call(name);
        expect(sent.status, await sent.clone().text()).toBe(200);
      }
      for (const config of [
        null,
        { path: "/v1/responses", input_tokens_path: "usage.input_tokens" },
      ]) {
        const name = config ? "count-unsafe-alias" : "count-disabled";
        await addModel(
          name,
          [
            {
              ...route(name, 800),
              adapterOverrides: { token_count: { chat: config } },
            },
          ],
          ["messages"],
        );
        const start = requests.length;
        const local = await call(name, "/v1/messages/count_tokens");
        expect(local.status).toBe(200);
        expect(local.headers.get("x-gateway-token-count-source")).toBe("client-estimate");
        expect(requests.length).toBe(start);
      }

      await addModel(
        "count-switch",
        [route("native-large", 999, 20), route("native-small", 128, 10)],
        ["messages"],
      );
      const update = await internalCall(runtime.internalApp, "PUT", "/internal/v1/models", {
        name: "count-switch",
        operations: ["messages"],
        max_output_tokens: 128,
        context_length: 512,
      });
      expect(update.status, JSON.stringify(update.data)).toBe(200);
      const start = requests.length;
      const ambiguous = await call("count-switch", "/v1/messages/count_tokens");
      expect(ambiguous.headers.get("x-gateway-token-count-source")).toBe("client-estimate");
      expect(requests.length).toBe(start);
      const switched = await call("count-switch");
      expect(switched.status, await switched.clone().text()).toBe(200);
      expect(requests.slice(start).map(({ body }) => body.model)).toEqual([
        "native-large",
        "native-small",
        "native-small",
      ]);

      for (const tpmLimit of [700, 1000]) {
        const name = `count-media-${tpmLimit}`;
        await addModel(name, [{ ...route(name, 800), tpmLimit }], ["messages"]);
        const msg = [
          {
            role: "user",
            content: [
              { type: "text", text: "Hello" },
              { type: "image", source: { type: "base64", media_type: "image/png", data: "AA==" } },
            ],
          },
        ];
        const offset = requests.length;
        const result = await call(name, "/v1/messages", { messages: msg });
        expect(result.status, await result.clone().text()).toBe(tpmLimit === 700 ? 429 : 200);
        expect(requests.slice(offset).map(({ path }) => path)).toEqual(
          tpmLimit === 700
            ? ["/openai/v1/count"]
            : ["/openai/v1/count", "/openai/v1/chat/completions"],
        );
        const sentParts = (requests[offset]!.body.messages as Array<{ content: unknown[] }>)[1]!
          .content;
        expect(sentParts[1]).toMatchObject({ type: "image_url" });
      }

      const clampModel = "count-after-clamp";
      await addModel(
        clampModel,
        [
          {
            ...route(clampModel, 600),
            adapterOverrides: {
              token_count: { chat: { path: "/v1/count", input_tokens_path: "total" } },
            },
            respond: (request, body) => {
              if (!new URL(request.url).pathname.endsWith("/count")) {
                return Response.json({
                  model: clampModel,
                  choices: [
                    {
                      index: 0,
                      message: { role: "assistant", content: "OK" },
                      finish_reason: "stop",
                    },
                  ],
                  usage: { prompt_tokens: 10, completion_tokens: 2 },
                });
              }
              const output = body.max_tokens ?? body.max_completion_tokens;
              return Response.json({ total: output === 128 ? 600 : 900 });
            },
          },
        ],
        ["messages"],
      );
      const unbounded = await call(clampModel, "/v1/messages", { max_tokens: 128 });
      expect(unbounded.status, await unbounded.clone().text()).toBe(200);
      const limited = await addKey({ spend_limit_atoms: "1350" });
      const offset = requests.length;
      const over = await call(clampModel, "/v1/messages", { max_tokens: 128 }, limited);
      expect(over.status, await over.clone().text()).toBe(422);
      expect(requests.slice(offset).map(({ path }) => path)).toEqual([
        "/openai/v1/count",
        "/openai/v1/count",
      ]);
      const outbound = requests
        .slice(offset)
        .map(({ body }) => Number(body.max_tokens ?? body.max_completion_tokens));
      expect(outbound[0]).toBe(128);
      expect(outbound[1]).toBeLessThan(128);
      const [released] =
        await db`SELECT state FROM public.billing_holds WHERE request_id=${over.headers.get("x-request-id")}`;
      expect(released?.state).toBe("RELEASED");
    },
    { minClampedOutputTokens: 1 },
  ));

test("property: conditional outbound pricing uses the sent value and cannot change after a budget clamp", () =>
  withBuiltinProviderFixture(
    async ({ runtime, addModel, addKey, key, requests }) => {
      const model = "conditional-reasoning-price";
      const upstreamModel = "conditional-reasoning-upstream";
      const plugin = await internalCall(runtime.internalApp, "PUT", "/internal/v1/plugins", {
        name: model,
        version: "1",
        capability: "PROVIDER",
        kind: "DECLARATIVE",
        provider_config: {
          base_dialect: "openai_chat",
          usage_dialect: "openai",
          auth: { scheme: "query", param_name: "token" },
          endpoints: { default: { path: "/v1/chat/completions" } },
          request_rules: [
            {
              match: { operation: "chat", fields: { reasoning_effort: "low", max_tokens: 8 } },
              body_transforms: [{ op: "force_set", path: "reasoning_effort", value: "high" }],
            },
          ],
        },
      });
      expect(plugin.status, JSON.stringify(plugin.data)).toBe(200);
      await publishPlugins(runtime, [[String(plugin.data.id), {}]]);
      await addModel(
        model,
        [
          {
            provider: "openai",
            upstreamModel,
            adapterVersionId: String(plugin.data.id),
            scenario: {},
            respond: () =>
              Response.json({
                id: "fixed-reply",
                model: upstreamModel,
                choices: [
                  {
                    index: 0,
                    message: { role: "assistant", content: "Answer" },
                    finish_reason: "stop",
                  },
                ],
                usage: { prompt_tokens: 10, completion_tokens: 2 },
              }),
          },
        ],
        ["chat"],
      );
      const rate = (numerator: string) => ({ numerator, denominator: "1" });
      const price = await internalCall(runtime.internalApp, "POST", "/internal/v1/prices", {
        side: "SUPPLIER",
        currency: "USD",
        rates: { input_tokens: rate("1"), output_tokens: rate("2") },
        ceilings: { input_tokens: "1000", output_tokens: "128" },
        pricing_spec: {
          matrix: [
            {
              match: { reasoning_effort: "high" },
              rates: { input_tokens: rate("100"), output_tokens: rate("200") },
            },
          ],
        },
      });
      expect(price.status, JSON.stringify(price.data)).toBe(201);
      const route = runtime.snapshot.get().routesByModel.get(model)![0]!;
      const updated = await internalCall(runtime.internalApp, "PUT", "/internal/v1/routes", {
        id: route.id,
        model_name: model,
        channel_id: route.channel_id,
        upstream_model: upstreamModel,
        billing_price_id: route.billing_price_id,
        cost_version_id: price.data.id,
        operation_allowlist: ["chat"],
      });
      expect(updated.status, JSON.stringify(updated.data)).toBe(200);

      const generate = (apiKey: string) =>
        runtime.publicApp.fetch(
          new Request("http://gateway.local/v1/chat/completions", {
            method: "POST",
            headers: { authorization: "Bearer " + apiKey, "content-type": "application/json" },
            body: JSON.stringify({
              model,
              reasoning_effort: "low",
              max_tokens: 8,
              messages: [{ role: "user", content: "Hello" }],
            }),
          }),
        );
      const response = await generate(key);
      expect(response.status, await response.clone().text()).toBe(200);
      expect(requests.at(-1)?.body).toMatchObject({ reasoning_effort: "high", max_tokens: 8 });
      const [charge] =
        await db`SELECT b.supplier_cost_atoms::text AS supplier, b.customer_atoms::text AS customer,
      h.held_atoms::text AS held FROM public.billing_charges b JOIN public.billing_holds h USING (request_id)
      WHERE request_id=${response.headers.get("x-request-id")}`;
      expect(charge).toMatchObject({ supplier: "1400", customer: "26" });

      const cappedKey = await addKey({ spend_limit_atoms: (BigInt(charge!.held) - 3n).toString() });
      const before = requests.length;
      const denied = await generate(cappedKey);
      expect(denied.status, await denied.clone().text()).toBe(422);
      expect(requests.length).toBe(before);
      const [hold] =
        await db`SELECT state FROM public.billing_holds WHERE request_id=${denied.headers.get("x-request-id")}`;
      expect(hold?.state).toBe("RELEASED");
    },
    { minClampedOutputTokens: 1 },
  ));

test.each([
  ["identical", 600, false, false, "1224"],
  ["different body", 600, true, false, "3024"],
  ["invalid count", 0, false, false, "3024"],
  ["unknown control", 600, false, true, "3024"],
] as const)(
  "symptom: native count for a function template ignores coverage (%s)",
  async (scenario, total, transformed, unknownControl, held) =>
    withBuiltinProviderFixture(async ({ runtime, addModel, key, requests }) => {
      const model = "native-function-template-" + scenario.replaceAll(" ", "-");
      await addModel(
        model,
        [
          {
            provider: "openai",
            upstreamModel: model,
            scenario: {},
            adapterOverrides: {
              token_count: {
                chat: {
                  path: "/v1/count",
                  input_tokens_path: "total",
                  ...(transformed && {
                    request_transforms: [{ op: "drop" as const, path: "functions" }],
                  }),
                },
              },
            },
            respond: (request) =>
              new URL(request.url).pathname.endsWith("/count")
                ? Response.json({ total })
                : Response.json({
                    model,
                    choices: [
                      {
                        index: 0,
                        message: { role: "assistant", content: "OK" },
                        finish_reason: "stop",
                      },
                    ],
                    usage: { prompt_tokens: 10, completion_tokens: 2 },
                  }),
          },
        ],
        ["chat"],
      );
      const functions = [{ name: "lookup", parameters: { type: "object", properties: {} } }];
      const result = await runtime.publicApp.fetch(
        new Request("http://gateway.local/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
          body: JSON.stringify({
            model,
            messages: [{ role: "user", content: "hello" }],
            functions,
            max_tokens: 8,
            ...(unknownControl && { vendor_feature: true }),
          }),
        }),
      );
      expect(result.status, await result.clone().text()).toBe(200);
      expect(requests.map(({ path }) => path)).toEqual([
        "/openai/v1/count",
        "/openai/v1/chat/completions",
      ]);
      expect(requests[0]!.body.functions).toEqual(transformed ? undefined : functions);
      expect(requests[1]!.body.functions).toEqual(functions);
      const bill = await runtime.queries.getRequestBilling(result.headers.get("x-request-id")!);
      expect(bill.hold).toMatchObject({ state: "SETTLED", heldAtoms: held });
      expect(bill.charge?.customerAtoms).toBe("26");
    }),
);
