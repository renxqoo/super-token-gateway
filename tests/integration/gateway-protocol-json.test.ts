import { expect, test } from "bun:test";
import { SSEParser } from "@gateway/protocol";
import official from "../fixtures/protocol-json.json";
import { withBuiltinProviderFixture } from "./gateway-builtin-provider-fixture.ts";
import { registerGatewayFixture } from "./gateway-fixture.ts";

registerGatewayFixture();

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
