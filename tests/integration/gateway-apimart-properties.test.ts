import { expect, test } from "bun:test";
import openai from "../../plugins/apimart/apimart.plugin.json";
import gemini from "../../plugins/apimart/apimart-gemini.plugin.json";
import { withBuiltinProviderFixture } from "./gateway-builtin-provider-fixture.ts";
import { internalCall, publishPlugins, registerGatewayFixture } from "./gateway-fixture.ts";

registerGatewayFixture();

type Gateway = Parameters<typeof publishPlugins>[0];

async function register(runtime: Gateway, plugin: typeof openai | typeof gemini) {
  const result = await internalCall(runtime.internalApp, "PUT", "/internal/v1/plugins", plugin);
  expect(result.status, JSON.stringify(result.data)).toBe(200);
  await publishPlugins(runtime, [[result.data.id]]);
  return String(result.data.id);
}

async function infer(runtime: Gateway, key: string, path: string, body: object) {
  const res = await runtime.publicApp.fetch(
    new Request("http://gateway.local" + path, {
      method: "POST",
      headers: { authorization: "Bearer " + key, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  const wire = await res.text();
  const id = res.headers.get("x-request-id");
  expect(id, wire).toBeTruthy();
  const bill = await runtime.queries.getRequestBilling(id!);
  return { status: res.status, wire, bill };
}

test.each(["chat", "responses", "gemini"] as const)(
  "property: registered APIMart %s routes preserve stream selection and both charges",
  async (protocol) =>
    withBuiltinProviderFixture(async ({ runtime, addModel, key, requests }) => {
      const native = protocol === "gemini";
      const adapterVersionId = await register(runtime, native ? gemini : openai);
      const model = "apimart-" + protocol;
      const upstreamModel = "served-" + protocol;
      const headers: { bearer: boolean; googleKey: boolean; query: string }[] = [];
      await addModel(
        model,
        [
          {
            provider: native ? "gemini" : "openai",
            adapterVersionId,
            upstreamModel,
            scenario: { output: "match-apimart" },
            respond(request) {
              const url = new URL(request.url);
              headers.push({
                bearer: request.headers.get("authorization") === "Bearer fixture-upstream-key",
                googleKey: request.headers.has("x-goog-api-key"),
                query: url.search,
              });
              if (!native) return;
              const payload = {
                candidates: [
                  {
                    index: 0,
                    content: { role: "model", parts: [{ text: "match-apimart" }] },
                    finishReason: "STOP",
                  },
                ],
                usageMetadata: {
                  promptTokenCount: 10,
                  cachedContentTokenCount: 3,
                  candidatesTokenCount: 5,
                  totalTokenCount: 15,
                },
              };
              return url.pathname.endsWith(":streamGenerateContent")
                ? new Response("data: " + JSON.stringify(payload) + "\n\n", {
                    headers: { "content-type": "text/event-stream" },
                  })
                : Response.json(payload);
            },
          },
        ],
        [protocol],
      );
      for (const stream of native ? [false, true] : [undefined, false, true]) {
        const action = stream ? "streamGenerateContent" : "generateContent";
        const path = native
          ? `/v1beta/models/${model}:${action}`
          : protocol === "responses"
            ? "/v1/responses"
            : "/v1/chat/completions";
        const fields = native
          ? { contents: [{ role: "user", parts: [{ text: "hi" }] }] }
          : protocol === "responses"
            ? { input: "hi", model, stream }
            : { messages: [{ role: "user", content: "hi" }], model, stream };
        const { status, wire, bill } = await infer(runtime, key, path, fields);
        expect(status, wire).toBe(200);
        expect(wire).toContain("match-apimart");
        const sent = requests.at(-1)!;
        expect(sent.path).toBe(
          native ? `/gemini/v1beta/models/${upstreamModel}:${action}` : "/openai" + path,
        );
        expect(headers.at(-1)).toEqual({
          bearer: true,
          googleKey: false,
          query: native && stream ? "?alt=sse" : "",
        });
        if (native) {
          expect(sent.body).not.toHaveProperty("model");
          expect(sent.body).not.toHaveProperty("stream");
        } else {
          expect(sent.body).toMatchObject({ model: upstreamModel, stream: stream ?? false });
          if (stream && protocol === "chat")
            expect(sent.body.stream_options).toMatchObject({ include_usage: true });
        }
        expect(bill.hold?.state).toBe("SETTLED");
        expect(bill.charge).toMatchObject({
          customerAtoms: "32",
          supplierCostAtoms: "32",
          usage: { input_tokens: "7", cached_input_tokens: "3", output_tokens: "5" },
        });
      }
    }),
);

test.each([true, false].map((allow_fallbacks) => ({ allow_fallbacks })))(
  "property: APIMart HTTP 402 respects allow_fallbacks=$allow_fallbacks and never charges for the rejected attempt",
  async ({ allow_fallbacks }) =>
    withBuiltinProviderFixture(async ({ runtime, addModel, key, requests }) => {
      const adapterVersionId = await register(runtime, openai);
      const model = "apimart-fallback";
      await addModel(model, [
        {
          provider: "openai",
          adapterVersionId,
          upstreamModel: "first",
          scenario: {},
          priority: 10,
          respond: () => Response.json({ error: { code: "insufficient_quota" } }, { status: 402 }),
        },
        {
          provider: "openai",
          upstreamModel: "spare",
          scenario: { output: "via-backup" },
          priority: 0,
        },
      ]);
      const { status, wire, bill } = await infer(runtime, key, "/v1/chat/completions", {
        model,
        messages: [{ role: "user", content: "hi" }],
        provider: { allow_fallbacks },
      });
      expect(
        requests.map(({ body }) => body.model),
        wire,
      ).toEqual(allow_fallbacks ? ["first", "spare"] : ["first"]);
      expect(
        bill.hold?.supplierHolds.filter((attempt) => attempt.state === "SETTLED"),
      ).toHaveLength(allow_fallbacks ? 1 : 0);
      if (allow_fallbacks) {
        expect(status, wire).toBe(200);
        expect(wire).toContain("via-backup");
        expect(bill.charge).toMatchObject({ customerAtoms: "32", supplierCostAtoms: "32" });
      } else {
        expect(status, wire).toBe(502);
        expect(JSON.parse(wire)).toMatchObject({ error: { code: "upstream_quota_depleted" } });
        expect(bill.hold?.state).toBe("RELEASED");
        expect(bill.charge).toBeNull();
      }
      expect(await runtime.ledger.auditConservation()).toMatchObject({
        ok: true,
        open_holds: 0,
        unknown_holds: 0,
      });
    }),
);
