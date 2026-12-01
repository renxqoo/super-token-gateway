import { expect, test } from "bun:test";
import { decodeRequest, encodeRequest, parseClientJson, stringifyExact } from "../index.ts";

const conversation = { messages: [{ role: "user", content: "Solve it" }] };
const geminiConversation = { contents: [{ role: "user", parts: [{ text: "Solve it" }] }] };
const loss = expect.objectContaining({ status: 422, code: "conversion_loss" });

test("Gemini thinking budget leaves room for an answer within the selected output cap", () => {
  const request = decodeRequest(
    { ...conversation, max_completion_tokens: 200, reasoning_effort: "high" },
    "chat",
  );
  const reasoningProfile = {
    kind: "budget",
    minimum: 128,
    can_disable: false,
    budgets: { high: 4096 },
  } as const;
  expect(
    encodeRequest(request, "gemini", "same-model", { defaultMaxTokens: 130, reasoningProfile })
      .generationConfig,
  ).toMatchObject({ thinkingConfig: { thinkingBudget: 129 } });
  expect(() =>
    encodeRequest(request, "gemini", "same-model", { defaultMaxTokens: 128, reasoningProfile }),
  ).toThrow(loss);
  expect(() => encodeRequest(request, "gemini", "same-model")).toThrow(loss);
});

test("Gemini thinking levels and summary requests map to Responses", () => {
  const request = decodeRequest(
    {
      ...geminiConversation,
      generation_config: { thinking_config: { thinking_level: "HIGH", include_thoughts: true } },
    },
    "gemini",
  );
  expect(encodeRequest(request, "responses", "gpt").reasoning).toEqual({
    effort: "high",
    summary: "auto",
  });
  expect(() => encodeRequest(request, "chat", "gpt")).toThrow(
    "generationConfig.thinkingConfig.includeThoughts",
  );
});

test("Gemini zero budget maps to none and compat reports dropping an exact positive budget", () => {
  const decode = (thinkingBudget: number) =>
    decodeRequest(
      {
        ...geminiConversation,
        generationConfig: { thinkingConfig: { thinkingBudget } },
      },
      "gemini",
    );
  expect(encodeRequest(decode(0), "chat", "gpt").reasoning_effort).toBe("none");
  expect(() => encodeRequest(decode(1800), "chat", "gpt")).toThrow(loss);
  const droppedFields: string[] = [];
  expect(
    encodeRequest(decode(1800), "chat", "gpt", { mode: "compat", droppedFields }).reasoning_effort,
  ).toBeUndefined();
  expect(droppedFields).toEqual(["generationConfig.thinkingConfig.thinkingBudget"]);
});

test.each([
  { thinkingLevel: "LOW", thinkingBudget: 0 },
  { thinkingLevel: "LOW", thinking_level: "LOW" },
  { thinkingLevel: "LOW", extra: true },
  { thinkingBudget: 0.5 },
  { includeThoughts: "false" },
])("malformed Gemini thinking settings are rejected in compat conversion %j", (thinkingConfig) => {
  expect(() =>
    decodeRequest({ ...geminiConversation, generationConfig: { thinkingConfig } }, "gemini", {
      mode: "compat",
    }),
  ).toThrow(loss);
});

test.each([undefined, null, false, true])(
  "Chat function strict=%s keeps its semantics when sent to Responses",
  (strict) => {
    const schema = {
      type: "object",
      properties: { location: { type: "string" } },
      ...(strict === true ? { required: ["location"] } : {}),
      additionalProperties: false,
    };
    const request = decodeRequest(
      {
        ...conversation,
        tools: [
          {
            type: "function",
            function: {
              name: "forecast",
              parameters: schema,
              ...(strict === undefined ? {} : { strict }),
            },
          },
        ],
      },
      "chat",
    );
    expect(encodeRequest(request, "responses", "gpt").tools).toMatchObject([
      { type: "function", name: "forecast", parameters: schema, strict: strict ?? false },
    ]);
  },
);

test.each([false, true])("Responses explicit strict=%s is preserved in Chat", (strict) => {
  const schema = { type: "object", properties: {}, required: [], additionalProperties: false };
  const request = decodeRequest(
    {
      input: "Use a tool",
      tools: [{ type: "function", name: "forecast", parameters: schema, strict }],
    },
    "responses",
  );
  expect(encodeRequest(request, "chat", "gpt").tools).toMatchObject([
    { type: "function", function: { name: "forecast", strict } },
  ]);
  if (strict)
    expect(() => encodeRequest(request, "gemini", "gemini-3.8-flash", { mode: "compat" })).toThrow(
      loss,
    );
});

test("strict function schema numbers retain their exact values in the wire body", () => {
  const body = parseClientJson(
    '{"messages":[{"role":"user","content":"Go"}],"tools":[{"type":"function","function":{"name":"lookup","strict":true,"parameters":{"type":"object","properties":{"n":{"type":"integer","minimum":9007199254740993}},"required":["n"],"additionalProperties":false}}}]}',
  ) as Record<string, unknown>;
  const payload = encodeRequest(decodeRequest(body, "chat"), "responses", "gpt");
  expect(stringifyExact(payload)).toContain('"minimum":9007199254740993');
});

test.each(["gemini", "messages", "responses"] as const)(
  "symptom: converted %s output schema rounds exact numerical constraints",
  (target) => {
    const body = parseClientJson(
      '{"messages":[{"role":"user","content":"Go"}],"response_format":{"type":"json_schema","json_schema":{"name":"result","schema":{"type":"object","properties":{"n":{"type":"integer","minimum":9007199254740993}}}}}}',
    ) as Record<string, unknown>;
    expect(stringifyExact(encodeRequest(decodeRequest(body, "chat"), target, "fixture"))).toContain(
      '"minimum":9007199254740993',
    );
  },
);

test("symptom: Gemini minimal reasoning is rejected before a custom Messages budget can map it", () => {
  const normalized = decodeRequest(
    {
      ...geminiConversation,
      generationConfig: { thinkingConfig: { thinkingLevel: "MINIMAL" } },
    },
    "gemini",
  );
  expect(
    encodeRequest(normalized, "messages", "fixture", {
      reasoningProfile: { kind: "budget", minimum: 1024, can_disable: false },
    }).thinking,
  ).toEqual({ type: "enabled", budget_tokens: 1024 });
  expect(() => encodeRequest(normalized, "messages", "fixture")).toThrow(loss);
});

test.each(["gemini", "messages"] as const)(
  "symptom: an undeclared high effort gets assigned a fixed reasoning budget on %s",
  (target) => {
    const request = decodeRequest(
      { ...conversation, max_completion_tokens: 8192, reasoning_effort: "high" },
      "chat",
    );
    expect(() =>
      encodeRequest(request, target, "fixture", {
        reasoningProfile: {
          kind: "budget",
          minimum: 128,
          can_disable: false,
          budgets: { low: 3072 },
        },
      }),
    ).toThrow(loss);
  },
);
