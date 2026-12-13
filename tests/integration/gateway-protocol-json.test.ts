import { expect, test } from "bun:test";
import { SSEParser } from "@gateway/ai";
import official from "../fixtures/protocol-json.json";
import { withBuiltinProviderFixture } from "./gateway-builtin-provider-fixture.ts";
import { registerGatewayFixture } from "./gateway-fixture.ts";

registerGatewayFixture();

test("four public protocols preserve reported token totals and the same amounts through JSON and SSE conversion", async () => {
  await withBuiltinProviderFixture(async ({ runtime, key, addModel, requests }) => {
    const protocols = ["chat", "responses", "messages", "gemini"] as const;
    const client = {
      chat: {
        path: "/v1/chat/completions",
        fields: { messages: [{ role: "user", content: "Hello" }], max_completion_tokens: 32 },
      },
      responses: { path: "/v1/responses", fields: { input: "Hello", max_output_tokens: 32 } },
      messages: {
        path: "/v1/messages",
        fields: { messages: [{ role: "user", content: "Hello" }], max_tokens: 32 },
      },
      gemini: {
        fields: {
          contents: [{ role: "user", parts: [{ text: "Hello" }] }],
          generationConfig: { maxOutputTokens: 32 },
        },
      },
    };
    for (const source of protocols) {
      const model = `projection-${source}`;
      const upstreamModel = `billing-${source}`;
      const answer = `answer from ${source}`;
      await addModel(
        model,
        [
          {
            provider:
              source === "messages" ? "anthropic" : source === "gemini" ? "gemini" : "openai",
            upstreamModel,
            scenario: { output: answer },
            ...(source === "chat" || source === "responses"
              ? {
                  adapterOverrides: {
                    upstream_protocol: source,
                    path_override: source === "chat" ? "/v1/chat/completions" : "/v1/responses",
                  },
                }
              : {}),
          },
        ],
        [...protocols],
      );
      for (const target of protocols) {
        for (const stream of [false, true]) {
          const path =
            target === "gemini"
              ? `/v1beta/models/${model}:${stream ? "streamGenerateContent" : "generateContent"}`
              : client[target].path;
          const response = await runtime.publicApp.fetch(
            new Request(`http://gw.local${path}`, {
              method: "POST",
              headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
              body: JSON.stringify({
                ...client[target].fields,
                ...(target !== "gemini" ? { model, stream } : {}),
                ...(target === "chat" && stream ? { stream_options: { include_usage: true } } : {}),
              }),
            }),
          );
          const wire = await response.text();
          const mode = `${source} to ${target}, ${stream ? "SSE" : "JSON"}`;
          expect(response.status, `${mode}: ${wire}`).toBe(200);
          expect(wire, mode).toContain(answer);
          const upstreamPath = {
            chat: "/openai/v1/chat/completions",
            responses: "/openai/v1/responses",
            messages: "/anthropic/v1/messages",
            gemini: `/gemini/v1beta/models/${upstreamModel}:${stream ? "streamGenerateContent" : "generateContent"}`,
          }[source];
          expect(requests.at(-1)?.path, mode).toBe(upstreamPath);

          const frames = stream
            ? new SSEParser()
                .feed(Buffer.from(wire), true)
                .filter(({ data }) => data && data !== "[DONE]")
                .map(({ data }) => JSON.parse(data))
            : [JSON.parse(wire)];
          const evidence = Object.assign(
            {},
            ...frames.map((frame) => {
              if (target === "gemini") return frame.usageMetadata;
              if (target === "responses" && stream) return frame.response?.usage;
              if (target === "messages") return frame.message?.usage ?? frame.usage;
              return frame.usage;
            }),
          );
          const allInput = source === "messages" ? 12 : 10;
          const thoughts = source === "messages" ? 0 : 2;
          if (target === "chat")
            expect(evidence, mode).toMatchObject({
              prompt_tokens: allInput,
              completion_tokens: 5,
              ...(source === "chat" ? {} : { total_tokens: allInput + 5 }),
              prompt_tokens_details: { cached_tokens: 3 },
            });
          if (target === "responses")
            expect(evidence, mode).toMatchObject({
              input_tokens: allInput,
              output_tokens: 5,
              total_tokens: allInput + 5,
              input_tokens_details: { cached_tokens: 3 },
              output_tokens_details: { reasoning_tokens: thoughts },
            });
          if (target === "messages")
            expect(evidence, mode).toMatchObject({
              input_tokens: 7,
              output_tokens: 5,
              cache_read_input_tokens: 3,
              ...(source === "messages" ? { cache_creation_input_tokens: 2 } : {}),
            });
          if (target === "gemini")
            expect(evidence, mode).toMatchObject({
              promptTokenCount: allInput,
              cachedContentTokenCount: 3,
              candidatesTokenCount: 5 - thoughts,
              thoughtsTokenCount: thoughts,
              totalTokenCount: allInput + 5,
            });
          const requestId = response.headers.get("x-request-id");
          expect(requestId, mode).toBeTruthy();
          const billing = await runtime.queries.getRequestBilling(requestId!);
          expect(billing.hold?.state, mode).toBe("SETTLED");
          expect(billing.charge, mode).toMatchObject({
            customerAtoms: "32",
            supplierCostAtoms: "32",
            usage: {
              input_tokens: "7",
              cached_input_tokens: "3",
              output_tokens: "5",
              ...(source === "messages" ? { cache_write_tokens: "2" } : { reasoning_tokens: "2" }),
            },
          });
        }
      }
    }
    expect(requests).toHaveLength(32);
    expect(await runtime.ledger.auditConservation()).toMatchObject({
      ok: true,
      open_holds: 0,
      unknown_holds: 0,
    });
  });
});

test("symptom: public JSON object requests lose their object constraint between gateway and Gemini HTTP", async () => {
  await withBuiltinProviderFixture(async ({ runtime, key, addModel, requests }) => {
    const gateway = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request, server) =>
        runtime.fetchPublic(request, {
          getPeerAddress: () => server.requestIP(request)?.address,
        }),
    });
    try {
      for (const { operation, fields, path, upstreamModel } of [
        {
          operation: "chat",
          fields: official.chatJsonObjectRequest,
          path: "/v1/chat/completions",
          upstreamModel: "gemini-3.8-flash",
        },
        {
          operation: "responses",
          fields: official.responsesJsonObjectRequest,
          path: "/v1/responses",
          upstreamModel: "gemini-3.1-flash-lite",
        },
      ] as const) {
        const model = `json-object-${operation}`;
        const json = '{"city":"Paris"}';
        await addModel(
          model,
          [
            {
              provider: "gemini",
              upstreamModel,
              scenario: { output: json },
            },
          ],
          [operation],
        );
        for (const stream of [false, true]) {
          const response = await fetch(new URL(path, gateway.url), {
            method: "POST",
            headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
            body: JSON.stringify({ model, stream, ...fields }),
          });
          const wire = await response.text();
          expect(response.status, wire).toBe(200);
          const upstream = requests.at(-1)!;
          expect(upstream.path).toBe(
            `/gemini/v1beta/models/${upstreamModel}:${stream ? "streamGenerateContent" : "generateContent"}`,
          );
          expect(upstream.body.generationConfig).toMatchObject({
            responseMimeType: "application/json",
            responseJsonSchema: { type: "object" },
          });
          const body = stream
            ? new SSEParser()
                .feed(Buffer.from(wire), true)
                .filter(({ data }) => data && data !== "[DONE]")
                .map(({ data }) => JSON.parse(data))
            : JSON.parse(wire);
          const text = stream
            ? (body as Record<string, unknown>[])
                .map((frame) =>
                  operation === "chat"
                    ? ((frame.choices as { delta?: { content?: string } }[] | undefined)?.[0]?.delta
                        ?.content ?? "")
                    : frame.type === "response.output_text.delta"
                      ? frame.delta
                      : "",
                )
                .join("")
            : operation === "chat"
              ? body.choices[0].message.content
              : body.output[0].content[0].text;
          expect(JSON.parse(text)).toEqual({ city: "Paris" });
          const billing = await runtime.queries.getRequestBilling(
            response.headers.get("x-request-id")!,
          );
          expect(billing.hold?.state).toBe("SETTLED");
          expect(billing.charge?.usage).toMatchObject({
            input_tokens: "7",
            cached_input_tokens: "3",
            output_tokens: "5",
            reasoning_tokens: "2",
          });
        }
      }
      expect(requests).toHaveLength(4);
      expect(await runtime.ledger.auditConservation()).toMatchObject({
        ok: true,
        open_holds: 0,
        unknown_holds: 0,
      });
    } finally {
      await gateway.stop(true);
    }
  });
});

test("property: Gemini resource routes dispatch a supported thinking level once and reject zero budget without a hold", async () => {
  await withBuiltinProviderFixture(async ({ runtime, key, addModel, requests }) => {
    for (const provider of ["gemini", "vertex"]) {
      const model = "resource-" + provider;
      await addModel(
        model,
        [{ provider, upstreamModel: "models/gemini-3.8-flash", scenario: {} }],
        ["gemini"],
      );
      for (const method of ["generateContent", "streamGenerateContent"]) {
        for (const allowed of [true, false]) {
          const before = requests.length;
          const thinkingConfig = allowed ? { thinkingLevel: "LOW" } : { thinkingBudget: 0 };
          const response = await runtime.publicApp.fetch(
            new Request("http://gw.local/v1beta/models/" + model + ":" + method, {
              method: "POST",
              headers: { authorization: "Bearer " + key, "content-type": "application/json" },
              body: JSON.stringify({
                contents: [{ role: "user", parts: [{ text: "Hi" }] }],
                generationConfig: { thinkingConfig },
              }),
            }),
          );
          const wire = await response.text();
          const label = JSON.stringify({ provider, method, thinkingConfig, wire });
          const id = response.headers.get("x-request-id");
          expect(id, label).toBeTruthy();
          const billing = await runtime.queries.getRequestBilling(id!);
          if (allowed) {
            expect(response.status, label).toBe(200);
            expect(requests, label).toHaveLength(before + 1);
            const sent = requests.at(-1)!;
            expect(sent.path, label).toEndWith("/models/gemini-3.8-flash:" + method);
            expect(sent.body.generationConfig, label).toMatchObject({ thinkingConfig });
            expect(billing.hold?.state, label).toBe("SETTLED");
            expect(billing.charge?.usage.output_tokens, label).toBe("5");
          } else {
            expect(response.status, label).toBe(422);
            expect(wire, label).toContain("unsupported_capability");
            expect(requests, label).toHaveLength(before);
            expect(billing.hold, label).toBeNull();
            expect(billing.charge, label).toBeNull();
          }
        }
      }
    }
    expect(await runtime.ledger.auditConservation()).toMatchObject({
      ok: true,
      open_holds: 0,
      unknown_holds: 0,
    });
  });
});
