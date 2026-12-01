import { expect, test } from "bun:test";
import { invokeInference, messagesOkBody, geminiOkBody } from "./proxy-response-harness.ts";

test("post-transform Gemini thinking always leaves an available answer token", async () => {
  for (const max of [127, 128, 129, 254, 255, 256, 257, 512]) {
    const result = await invokeInference(geminiOkBody, {
      upstreamKind: "gemini",
      upstreamModel: "gemini-2.5-pro",
      modelMaxOutputTokens: 256,
      fields: { reasoning_effort: "high" },
      overrides: {
        request_transforms: [{ op: "clamp", path: "generationConfig.maxOutputTokens", max }],
      },
    });
    if (result.status === 200) {
      const sent = JSON.parse(result.dispatchedBodies[0]!).generationConfig;
      expect(sent.maxOutputTokens).toBe(Math.min(max, 256));
      expect(sent.thinkingConfig.thinkingBudget).toBeGreaterThanOrEqual(128);
      expect(sent.thinkingConfig.thinkingBudget).toBeLessThan(sent.maxOutputTokens);
      expect(result.finalized).toEqual(["SETTLED"]);
    } else {
      expect(result.status, result.wire).toBe(422);
      expect(result.wire).toContain("conversion_loss");
      expect(result.holds).toBe(0);
      expect(result.dispatches).toBe(0);
    }
    if (max <= 128) expect(result.status).toBe(422);
    if (max >= 256) expect(result.status).toBe(200);
  }
});

test("integer thinking budgets stay distinguishable from nearby exact decimal inputs", async () => {
  for (const integral of [128, 142, 200]) {
    for (const ending of ["", ".000000000000000000001", ".999999999999999999999"]) {
      const literal = String(integral) + ending;
      const result = await invokeInference(geminiOkBody, {
        operation: "gemini",
        upstreamKind: "gemini",
        upstreamModel: "gemini-2.5-pro",
        modelMaxOutputTokens: 256,
        rawJsonBody:
          '{"model":"test-chat","contents":[{"role":"user","parts":[{"text":"ok"}]}],"generationConfig":{"thinkingConfig":{"thinkingBudget":' +
          literal +
          "}}}",
      });
      expect(result.status, result.wire).toBe(ending ? 422 : 200);
      if (ending) {
        expect(result.wire).toContain("unsupported_capability");
        expect(result.holds).toBe(0);
        expect(result.dispatches).toBe(0);
      } else {
        expect(
          JSON.parse(result.dispatchedBodies[0]!).generationConfig.thinkingConfig.thinkingBudget,
        ).toBe(integral);
      }
    }
  }
});

test("valid Chat history converts and an invalid message element rejects before the hold", async () => {
  const originals = [
    { role: "user", content: "a" },
    { role: "assistant", content: "b" },
    { role: "user", content: "c" },
  ];
  const ok = await invokeInference(geminiOkBody, {
    upstreamKind: "gemini",
    fields: { messages: originals },
  });
  expect(ok.status, ok.wire).toBe(200);
  expect(ok.dispatches).toBe(1);
  for (const invalid of [null, 17, "unstructured"]) {
    for (let index = 0; index <= originals.length; index++) {
      const messages: unknown[] = [...originals];
      messages.splice(index, 0, invalid);
      const result = await invokeInference(geminiOkBody, {
        upstreamKind: "gemini",
        fields: { messages },
      });
      expect(result.status, result.wire).toBe(400);
      expect(result.wire).toContain("invalid_request");
      expect(result.holds).toBe(0);
      expect(result.dispatches).toBe(0);
    }
  }
});

test("each Responses tool result keeps its own media sequence and ID in Messages history", async () => {
  const text = { type: "input_text", text: "ok" };
  for (const count of [1, 2, 4]) {
    for (const imageFirst of [false, true]) {
      const ids = Array.from({ length: count }, (_, i) => "call_" + i);
      const dataFor = (index: number) => Buffer.from("test" + index).toString("base64");
      const mimeFor = (index: number) => (index % 2 ? "image/jpeg" : "image/png");
      const history = [
        { type: "message", role: "user", content: "inspect" },
        ...ids.map((call_id) => ({
          type: "function_call",
          call_id,
          name: "inspect",
          arguments: "{}",
        })),
        ...ids.map((call_id, index) => {
          const image = {
            type: "input_image",
            image_url: "data:" + mimeFor(index) + ";base64," + dataFor(index),
          };
          return {
            type: "function_call_output",
            call_id,
            output: imageFirst ? [image, text] : [text, image],
          };
        }),
      ];
      const result = await invokeInference(messagesOkBody, {
        operation: "responses",
        upstreamKind: "anthropic",
        fields: { input: history },
      });
      expect(result.status, result.wire).toBe(200);
      const outputs = JSON.parse(result.dispatchedBodies[0]!).messages.at(-1).content;
      expect(outputs).toEqual(
        ids.map((id, index) => {
          const targetText = { type: "text", text: "ok" };
          const media = {
            type: "image",
            source: { type: "base64", media_type: mimeFor(index), data: dataFor(index) },
          };
          return {
            type: "tool_result",
            tool_use_id: id,
            content: imageFirst ? [media, targetText] : [targetText, media],
          };
        }),
      );
    }
  }
});
