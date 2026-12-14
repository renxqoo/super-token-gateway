import { expect, test } from "bun:test";
import { parseClientJson, stringifyExact } from "../../index.ts";
import { requestsExplicitReasoning } from "../request-reasoning.ts";
import { decodeRequest, encodeRequest } from "../request.ts";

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

test.each([
  ["summarized", true],
  ["omitted", false],
] as const)(
  "symptom: Messages thinking.display=%s is rejected instead of mapping to Gemini",
  (display, includeThoughts) => {
    const request = decodeRequest(
      {
        ...conversation,
        thinking: { type: "adaptive", display },
        output_config: { effort: "low" },
      },
      "messages",
    );
    expect(
      encodeRequest(request, "gemini", "gemini", {
        reasoningProfile: { kind: "level", values: ["low"] },
      }).generationConfig,
    ).toMatchObject({ thinkingConfig: { thinkingLevel: "LOW", includeThoughts } });
    if (display === "summarized") {
      expect(() => encodeRequest(request, "chat", "gpt")).toThrow(
        expect.objectContaining({
          status: 422,
          code: "conversion_loss",
          message: expect.stringContaining("thinking.display"),
        }),
      );
    } else {
      expect(encodeRequest(request, "chat", "gpt").reasoning_effort).toBe("low");
    }
  },
);

test.each([
  [null, undefined, undefined],
  ["omitted", undefined, undefined],
  ["summarized", { summary: "auto" }, { includeThoughts: true }],
] as const)(
  "symptom: adaptive Messages injects a reasoning level into Responses or Gemini when display=%s",
  (display, reasoning, thinkingConfig) => {
    const request = decodeRequest(
      { ...conversation, thinking: { type: "adaptive", display } },
      "messages",
    );
    const droppedFields: string[] = [];
    expect(
      encodeRequest(request, "responses", "gpt", { mode: "compat", droppedFields }).reasoning,
    ).toEqual(reasoning);
    expect(droppedFields).toEqual(["thinking.type"]);
    expect(encodeRequest(request, "gemini", "gemini", { mode: "compat" }).generationConfig).toEqual(
      thinkingConfig ? { thinkingConfig } : {},
    );
  },
);

test("symptom: Messages thinking.display is rejected after compat can convert a manual budget", () => {
  const fields = {
    ...conversation,
    thinking: { type: "enabled", budget_tokens: 6000, display: "omitted" },
  };
  expect(() => decodeRequest(fields, "messages")).toThrow("thinking.budget_tokens");
  const request = decodeRequest(fields, "messages", { mode: "compat" });
  const droppedFields: string[] = [];
  const payload = encodeRequest(request, "responses", "gpt", { mode: "compat", droppedFields });
  expect(payload.reasoning).toEqual({ effort: "medium" });
  expect(droppedFields).toEqual(["thinking.budget_tokens"]);
});

test.each(["updates", "hidden", false])(
  "unsupported Messages thinking.display=%j is rejected in compat",
  (display) => {
    expect(() =>
      decodeRequest({ ...conversation, thinking: { type: "adaptive", display } }, "messages", {
        mode: "compat",
      }),
    ).toThrow("thinking.display");
  },
);

test("Messages thinking.display is invalid when thinking is disabled", () => {
  expect(() =>
    decodeRequest(
      { ...conversation, thinking: { type: "disabled", display: "omitted" } },
      "messages",
    ),
  ).toThrow("thinking.display");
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
    for (const keyword of ["minimum", "maximum", "multipleOf"]) {
      for (const literal of [
        "9007199254740993",
        "9007199254740997",
        "12345678901234567890123456789",
      ]) {
        const schema = {
          type: "object",
          properties: { n: { type: "integer", [keyword]: "REPLACE_INTEGER" } },
        };
        const json = JSON.stringify({
          messages: [{ role: "user", content: "Go" }],
          response_format: { type: "json_schema", json_schema: { name: "result", schema } },
        }).replace('"REPLACE_INTEGER"', literal);
        const body = parseClientJson(json) as Record<string, unknown>;
        expect(
          stringifyExact(encodeRequest(decodeRequest(body, "chat"), target, "fixture")),
        ).toContain(`"${keyword}":${literal}`);
      }
    }
  },
);

test.each([127, 1024, 2048])(
  "Gemini minimal reasoning uses the custom Messages minimum of %i",
  (minimum) => {
    const normalized = decodeRequest(
      {
        ...geminiConversation,
        generationConfig: { thinkingConfig: { thinkingLevel: "MINIMAL" } },
      },
      "gemini",
    );
    expect(
      encodeRequest(normalized, "messages", "fixture", {
        reasoningProfile: { kind: "budget", minimum, can_disable: false },
      }).thinking,
    ).toEqual({ type: "enabled", budget_tokens: minimum });
    expect(() => encodeRequest(normalized, "messages", "fixture")).toThrow(loss);
  },
);

test.each(["gemini", "messages"] as const)(
  "symptom: undeclared reasoning efforts get assigned fixed budgets on %s",
  (target) => {
    const efforts = ["low", "medium", "high", "xhigh"];
    const allowance = [257, 513, 1025, 2049];
    for (let mask = 0; mask < 2 ** efforts.length; mask++) {
      const budgets: Record<string, number> = {};
      for (const [i, effort] of efforts.entries())
        if ((mask & (1 << i)) !== 0) budgets[effort] = allowance[i]!;
      const reasoningProfile = {
        kind: "budget",
        minimum: 128,
        can_disable: false,
        budgets,
      } as const;
      for (const [i, effort] of efforts.entries()) {
        const request = decodeRequest(
          { ...conversation, max_completion_tokens: 8192, reasoning_effort: effort },
          "chat",
        );
        const convert = () => encodeRequest(request, target, "fixture", { reasoningProfile });
        const label = `${target} / ${effort} / profile ${mask}`;
        if ((mask & (1 << i)) === 0) expect(convert, label).toThrow(loss);
        else if (target === "gemini")
          expect(convert().generationConfig, label).toMatchObject({
            thinkingConfig: { thinkingBudget: allowance[i] },
          });
        else
          expect(convert().thinking, label).toEqual({
            type: "enabled",
            budget_tokens: allowance[i],
          });
      }
    }
  },
);

test.each([
  ["chat", { reasoning_effort: "low" }, true],
  ["chat", { reasoning_effort: "none" }, false],
  ["chat", { reasoning_effort: "" }, false],
  ["chat", {}, false],
  ["responses", { reasoning: { effort: "high" } }, true],
  ["responses", { reasoning: { effort: "none", summary: "auto" } }, false],
  ["messages", { output_config: { effort: "medium" } }, true],
  ["messages", { thinking: { type: "enabled", budget_tokens: 2048 } }, true],
  ["messages", { thinking: { type: "adaptive" } }, false],
  ["messages", { thinking: { type: "disabled" } }, false],
  ["gemini", { generationConfig: { thinkingConfig: { thinkingLevel: "LOW" } } }, true],
  ["gemini", { generation_config: { thinking_config: { thinking_budget: 512 } } }, true],
  ["gemini", { generationConfig: { thinkingConfig: { thinkingBudget: 0 } } }, false],
  ["gemini", { generationConfig: { thinkingConfig: { includeThoughts: true } } }, false],
] as const)("a %s request %j explicitly asks for reasoning: %p", (protocol, body, expected) => {
  expect(requestsExplicitReasoning(protocol, body)).toBe(expected);
});
