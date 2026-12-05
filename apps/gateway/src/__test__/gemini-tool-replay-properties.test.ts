import { expect, test } from "bun:test";
import { gemini, jsonFrames, sourceFrames } from "./conversation-moderation-fixture.ts";
import { invokeInference } from "./proxy-response-harness.ts";

const prompt = { role: "user", content: "Return the policy in JSON." };

test.each([
  { transport: "unary", stream: false, fast: false },
  { transport: "realtime", stream: true, fast: false },
  { transport: "buffered", stream: true, fast: true },
])(
  "symptom: Gemini tool signature is missing from the next request after $transport Chat",
  async ({ stream, fast }) => {
    const tools = [
      {
        type: "function",
        function: {
          name: "lookup",
          parameters: { type: "object", properties: { city: { type: "string" } } },
        },
      },
    ];
    const route = { upstreamKind: "gemini", upstreamModel: "gemini-3-pro-preview" } as const;
    for (const count of [1, 2, 5]) {
      for (let variant = 0; variant < 4; variant++) {
        const parts = Array.from({ length: count }, (_, index) => ({
          functionCall: {
            ...((variant + index) & 1 ? { id: `native_${variant}_${index}` } : {}),
            name: "lookup",
            args: { city: `${["Paris", "大阪", "Oslo", "🧪", "e\u0301"][index]}-${index}` },
          },
          ...((variant + index) & 2
            ? {}
            : { thoughtSignature: btoa(`signature-${variant}-${index}`) }),
        }));
        const first = gemini(parts, "STOP");
        const result = await invokeInference(
          stream ? sourceFrames([first]) : JSON.stringify(first),
          {
            ...route,
            stream,
            fast,
            fields: { messages: [prompt], tools },
          },
        );
        expect(result.status).toBe(200);
        const calls: { id: string; type: string; function: { name: string; arguments: string } }[] =
          stream
            ? jsonFrames(result.wire)
                .flatMap((frame) => frame.choices?.[0]?.delta?.tool_calls ?? [])
                .map(({ id, type, function: fn }) => ({ id, type, function: fn }))
            : JSON.parse(result.wire).choices[0].message.tool_calls;
        expect(calls.map((call) => JSON.parse(call.function.arguments))).toEqual(
          parts.map((part) => part.functionCall.args),
        );
        expect(new Set(calls.map((call) => call.id)).size).toBe(count);
        expect(calls.every((call) => typeof call.id === "string" && call.id.length > 0)).toBe(true);
        const order = Array.from({ length: count }, (_, index) => index);
        if (variant % 2) order.reverse();
        const replies = parts.map((_, index) => JSON.stringify({ forecast: `weather-${index}` }));
        const second = await invokeInference(JSON.stringify(gemini([{ text: "Done" }], "STOP")), {
          ...route,
          fields: {
            messages: [
              prompt,
              { role: "assistant", content: null, tool_calls: calls },
              ...order.map((index) => ({
                role: "tool",
                tool_call_id: calls[index]!.id,
                content: replies[index],
              })),
            ],
            tools,
          },
        });
        expect(second.status).toBe(200);
        const { contents } = JSON.parse(second.dispatchedBodies[0]!);
        const geminiIds = parts.map(
          (part, index) =>
            part.functionCall.id ?? (part.thoughtSignature ? undefined : calls[index]!.id),
        );
        expect(contents[1].parts).toEqual(
          parts.map((part, index) => ({
            ...part,
            functionCall: {
              ...part.functionCall,
              ...(geminiIds[index] ? { id: geminiIds[index] } : {}),
            },
          })),
        );
        expect(contents[2].parts).toEqual(
          order.map((index) => {
            const id = geminiIds[index];
            return {
              functionResponse: {
                ...(id ? { id } : {}),
                name: "lookup",
                response: { result: replies[index] },
              },
            };
          }),
        );
      }
    }
  },
);
