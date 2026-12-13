import { expect, test } from "bun:test";
import type { Operation } from "@gateway/ai/values";
import { invokeInference } from "./proxy-response-harness.ts";
import { chatUsage, geminiFields, geminiUsage, usage } from "./conversation-moderation-fixture.ts";

const redact = (text: string) => text.replaceAll("secret", "[hidden]");

const requests = {
  chat: {},
  completions: { prompt: "Hi" },
  messages: {},
  responses: { input: "Hi" },
  gemini: geminiFields,
} satisfies Partial<Record<Operation, Record<string, unknown>>>;

type Conversation = keyof typeof requests;

const wireUsage = {
  chat: { usage: chatUsage },
  completions: { usage: chatUsage },
  messages: { usage: { input_tokens: 11, output_tokens: 8 } },
  responses: { usage: { input_tokens: 11, output_tokens: 8, total_tokens: 19 } },
  gemini: { usageMetadata: geminiUsage },
} satisfies Record<Conversation, Record<string, unknown>>;

function envelope(operation: Conversation, fields: Record<string, unknown>) {
  const base = {
    chat: { id: "chatcmpl_1", object: "chat.completion", model: "test-chat" },
    completions: { id: "cmpl_1", object: "text_completion", model: "test-chat" },
    messages: { id: "msg_1", type: "message", role: "assistant", model: "test-chat" },
    responses: { id: "resp_1", object: "response", model: "test-chat", status: "completed" },
    gemini: {},
  }[operation];
  return { ...base, ...fields, ...wireUsage[operation] };
}

async function moderate(
  operation: Conversation,
  fields: Record<string, unknown> | string,
  transformStreamContent: (text: string) => string | null = redact,
) {
  const result = await invokeInference(
    typeof fields === "string" ? fields : JSON.stringify(envelope(operation, fields)),
    {
      operation,
      fields: requests[operation],
      outputPolicy: "on_response",
      transformStreamContent,
    },
  );
  return { ...result, body: JSON.parse(result.wire) };
}

const chatChoice = (message: Record<string, unknown>, rest: Record<string, unknown> = {}) => ({
  choices: [
    { index: 0, message: { role: "assistant", ...message }, finish_reason: "stop", ...rest },
  ],
});
const geminiParts = (parts: unknown[], rest: Record<string, unknown> = {}) => ({
  candidates: [{ index: 0, content: { role: "model", parts }, finishReason: "STOP", ...rest }],
});
const outputText = (text: string, rest: Record<string, unknown> = {}) => ({
  type: "output_text",
  text,
  annotations: [],
  ...rest,
});
const message = (id: string, content: unknown[]) => ({
  id,
  type: "message",
  role: "assistant",
  status: "completed",
  content,
});

const leaks: {
  name: string;
  operation: Conversation;
  fields: Record<string, unknown>;
}[] = [
  {
    name: "Completions text",
    operation: "completions",
    fields: { choices: [{ index: 0, text: "a secret", logprobs: null, finish_reason: "stop" }] },
  },
  {
    name: "Completions token probabilities",
    operation: "completions",
    fields: {
      choices: [
        {
          index: 0,
          text: "a secret",
          logprobs: { tokens: ["a", " secret"], token_logprobs: [-1, -1] },
          finish_reason: "stop",
        },
      ],
    },
  },
  {
    name: "a Chat audio transcript",
    operation: "chat",
    fields: chatChoice({
      content: null,
      audio: { id: "audio_1", transcript: "a secret", data: "audio", expires_at: 1 },
    }),
  },
  {
    name: "Chat audio of a redacted transcript",
    operation: "chat",
    fields: chatChoice({
      content: null,
      audio: { id: "audio_1", transcript: "a secret", data: "secret-audio", expires_at: 1 },
    }),
  },
  {
    name: "a Messages citation",
    operation: "messages",
    fields: {
      content: [
        {
          type: "text",
          text: "Quoted",
          citations: [{ type: "char_location", cited_text: "a secret", document_index: 0 }],
        },
      ],
    },
  },
  {
    name: "Chat token probabilities",
    operation: "chat",
    fields: chatChoice(
      { content: "a secret" },
      { logprobs: { content: [{ token: "secret", logprob: -1 }] } },
    ),
  },
  {
    name: "Chat text parts",
    operation: "chat",
    fields: chatChoice({ content: [{ type: "text", text: "a secret" }] }),
  },
  {
    name: "a Chat refusal",
    operation: "chat",
    fields: chatChoice({ content: null, refusal: "a secret" }),
  },
  {
    name: "Gemini token scores",
    operation: "gemini",
    fields: geminiParts([{ text: "a secret" }], {
      avgLogprobs: -1,
      logprobsResult: { chosenCandidates: [{ token: "secret", logProbability: -1 }] },
    }),
  },
  {
    name: "Gemini grounding segments",
    operation: "gemini",
    fields: geminiParts([{ text: "a secret" }], {
      groundingMetadata: {
        groundingSupports: [{ segment: { endIndex: 8, text: "a secret" } }],
      },
    }),
  },
  {
    name: "the Responses aggregate text",
    operation: "responses",
    fields: { output: [message("m", [outputText("a secret")])], output_text: "a secret" },
  },
  {
    name: "Responses token probabilities",
    operation: "responses",
    fields: {
      output: [
        message("m", [outputText("a secret", { logprobs: [{ token: "secret", logprob: -1 }] })]),
      ],
    },
  },
  {
    name: "a Responses refusal",
    operation: "responses",
    fields: { output: [message("m", [{ type: "refusal", refusal: "a secret" }])] },
  },
  {
    name: "Responses reasoning text",
    operation: "responses",
    fields: {
      output: [
        {
          id: "r",
          type: "reasoning",
          summary: [],
          content: [{ type: "reasoning_text", text: "a secret" }],
        },
        message("m", [outputText("done")]),
      ],
    },
  },
  {
    name: "a Responses reasoning summary",
    operation: "responses",
    fields: {
      output: [
        { id: "r", type: "reasoning", summary: [{ type: "summary_text", text: "a secret" }] },
        message("m", [outputText("done")]),
      ],
    },
  },
];

test.each(leaks)(
  "symptom: redacted output still reaches the client through $name",
  async ({ operation, fields }) => {
    const result = await moderate(operation, fields);
    expect(result.status, result.wire).toBe(200);
    expect(result.wire).toContain("[hidden]");
    expect(result.wire).not.toContain("secret");
    expect(result.settledUsages).toEqual([usage]);
  },
);

test.each(leaks)(
  "property: output review can block text delivered as $name",
  async ({ operation, fields }) => {
    const blocked = await moderate(operation, fields, (text) =>
      text.includes("secret") ? null : text,
    );
    expect(blocked.status, blocked.wire).toBe(400);
    expect(blocked.wire).not.toContain("secret");
    expect(blocked.finalized).toEqual(["SETTLED"]);
  },
);

test("symptom: redaction moves Messages text ahead of its thinking block", async () => {
  const thinking = { type: "thinking", thinking: "plan", signature: "sig" };
  const tool = { type: "tool_use", id: "call", name: "lookup", input: { id: 1 } };
  const { body } = await moderate("messages", {
    content: [
      thinking,
      { type: "text", text: "first secret part" },
      tool,
      { type: "text", text: "second secret part" },
    ],
    stop_reason: "tool_use",
  });
  expect(body.content).toEqual([
    thinking,
    { type: "text", text: "first [hidden] part" },
    tool,
    { type: "text", text: "second [hidden] part" },
  ]);
});

test("symptom: redaction moves Gemini tools ahead of text and drops its signature", async () => {
  const tool = { functionCall: { name: "lookup", args: { id: 1 } } };
  const { body } = await moderate(
    "gemini",
    geminiParts([
      { text: "plan", thought: true },
      { text: "first secret part", thoughtSignature: "sig" },
      tool,
      { text: "second secret part" },
    ]),
  );
  expect(body.candidates[0].content.parts).toEqual([
    { text: "plan", thought: true },
    { text: "first [hidden] part", thoughtSignature: "sig" },
    tool,
    { text: "second [hidden] part" },
  ]);
});

test("symptom: redaction merges Responses messages, replaces their IDs and drops refusals", async () => {
  const reasoning = { id: "r", type: "reasoning", summary: [], encrypted_content: "opaque" };
  const tool = { id: "t", type: "function_call", call_id: "c", name: "lookup", arguments: "{}" };
  const { body } = await moderate("responses", {
    output: [
      reasoning,
      message("first", [
        outputText("first secret part"),
        { type: "refusal", refusal: "declined the secret here" },
      ]),
      tool,
      message("second", [outputText("second secret part")]),
    ],
    output_text: "first secret partsecond secret part",
  });
  expect(body.output).toEqual([
    reasoning,
    message("first", [
      outputText("first [hidden] part"),
      { type: "refusal", refusal: "declined the [hidden] here" },
    ]),
    tool,
    message("second", [outputText("second [hidden] part")]),
  ]);
  expect(body.output_text).toBe("first [hidden] partsecond [hidden] part");
});

test.each([
  {
    operation: "chat" as const,
    body: '{"choices":[{"index":9007199254740993,"message":{"role":"assistant","content":"secret"},"finish_reason":"stop"}],"usage":{"prompt_tokens":11,"completion_tokens":8}}',
  },
  {
    operation: "gemini" as const,
    body: '{"candidates":[{"index":9007199254740993,"content":{"role":"model","parts":[{"text":"secret"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":11,"candidatesTokenCount":8}}',
  },
])("symptom: redacting a $operation response rounds an exact number", async (c) => {
  const result = await moderate(c.operation, c.body);
  expect(result.status, result.wire).toBe(200);
  expect(result.wire).toContain("9007199254740993");
  expect(result.wire).not.toContain("secret");
});

const SEED = 20261202;

function makeRng(seed: number) {
  let state = seed >>> 0;
  return (low: number, high: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return low + Math.floor((state / 0x100000000) * (high - low + 1));
  };
}

const tools = {
  messages: (id: number) => ({ type: "tool_use", id: `call_${id}`, name: "lookup", input: { id } }),
  gemini: (id: number) => ({ functionCall: { name: "lookup", args: { id } } }),
  responses: (id: number) => ({
    id: `tool_${id}`,
    type: "function_call",
    call_id: `call_${id}`,
    name: "lookup",
    arguments: "{}",
  }),
};

function buildEntries(
  operation: keyof typeof tools,
  entries: readonly (string | number)[],
): Record<string, unknown> {
  const built = entries.map((entry, index) => {
    if (typeof entry === "number") return tools[operation](entry);
    if (operation === "messages") return { type: "text", text: entry };
    if (operation === "gemini") return { text: entry, thoughtSignature: `sig_${index}` };
    return message(`message_${index}`, [outputText(entry)]);
  });
  if (operation === "messages") return { content: built, stop_reason: "end_turn" };
  if (operation === "gemini") return geminiParts(built);
  return { output: built, output_text: entries.filter((e) => typeof e === "string").join("") };
}

type ResponseEntry = { text?: string; content?: [{ text: string }] };
type ResponseBody = {
  choices: [{ message: { content: string } }];
  content: ResponseEntry[];
  output: ResponseEntry[];
  candidates: [{ content: { parts: ResponseEntry[] } }];
};

function readEntries(operation: keyof typeof tools, body: ResponseBody): ResponseEntry[] {
  if (operation === "messages") return body.content;
  return operation === "gemini" ? body.candidates[0].content.parts : body.output;
}

test.each(["messages", "gemini", "responses"] as const)(
  `property: rewritten %s text stays in its own entries and contains only approved text (seed ${SEED})`,
  async (operation) => {
    const int = makeRng(SEED);
    const pieces = ["secret", "界", "🙂", "plain ", "x", "\n"];
    const write = () => Array.from({ length: int(1, 8) }, () => pieces[int(0, 5)]!).join("");
    const rewrites: ((text: string) => string)[] = [
      (text) => `<${text.replaceAll("secret", "*")}>`,
      (text) => text.replaceAll("secret", "[hidden]"),
      () => "🙂replaced界",
      () => "",
    ];
    for (let round = 0; round < 120; round++) {
      const entries = Array.from({ length: int(1, 6) }, (_, index) =>
        int(0, 2) === 0 ? index : write(),
      );
      const texts = entries.filter((entry) => typeof entry === "string");
      if (!texts.length) continue;
      const source = texts.join("");
      const approved = rewrites[round % rewrites.length]!(source);
      let reviewed = "";
      const result = await moderate(operation, buildEntries(operation, entries), (text) => {
        reviewed = text;
        return approved;
      });
      const label = `${operation} round ${round}: ${JSON.stringify({ entries, approved })}`;
      expect(result.status, label).toBe(200);
      expect(reviewed, label).toBe(source);
      const delivered = readEntries(operation, result.body).map((entry) =>
        operation === "responses" ? (entry.content?.[0].text ?? entry) : (entry.text ?? entry),
      );
      const deliveredTexts = delivered.filter((entry) => typeof entry === "string");
      expect(deliveredTexts.join(""), label).toBe(approved);
      expect(
        deliveredTexts.every((text) => text.isWellFormed()),
        label,
      ).toBe(true);
      if (operation === "responses") expect(result.body.output_text, label).toBe(approved);
      const placed = delivered.map((entry, index) =>
        typeof entry === "string" ? entry : (entries[index] as number),
      );
      expect(result.body, label).toEqual(envelope(operation, buildEntries(operation, placed)));
    }
  },
  30_000,
);

test.each([
  {
    operation: "chat" as const,
    fields: chatChoice({ content: null, tool_calls: [] }),
    read: (body: ResponseBody) => body.choices[0].message.content,
  },
  {
    operation: "messages" as const,
    fields: { content: [tools.messages(1)], stop_reason: "tool_use" },
    read: (body: ResponseBody) => body.content[1]?.text,
  },
  {
    operation: "responses" as const,
    fields: { output: [tools.responses(1)], output_text: "" },
    read: (body: ResponseBody) => body.output[1]?.content?.[0].text,
  },
  {
    operation: "gemini" as const,
    fields: geminiParts([tools.gemini(1)]),
    read: (body: ResponseBody) => body.candidates[0].content.parts[1]?.text,
  },
])(
  "property: a review notice follows existing $operation output when there is no text",
  async (c) => {
    const result = await moderate(c.operation, c.fields, () => "notice");
    expect(result.status, result.wire).toBe(200);
    expect(c.read(result.body)).toBe("notice");
    if (c.operation === "chat") {
      expect(result.finalized).toEqual(["UNKNOWN"]);
      expect(result.deliveryReviews).toMatchObject([{ reason: "NO_OUTPUT", measured: { usage } }]);
      expect(result.settledUsages).toEqual([]);
    } else expect(result.settledUsages).toEqual([usage]);
  },
);

test("property: redaction keeps Messages citations beside their own text", async () => {
  const quote = (cited_text: string, index: number) => ({
    type: "char_location",
    cited_text,
    document_index: index,
  });
  const { body } = await moderate("messages", {
    content: [
      {
        type: "text",
        text: "first sec",
        citations: [quote("one secret quote", 0), quote("second quote", 1)],
      },
      { type: "text", text: "ret end", citations: [quote("third secret quote", 2)] },
    ],
  });
  expect(body.content.map((block: { text: string }) => block.text).join("")).toBe(
    "first [hidden] end",
  );
  expect(body.content.map((block: { citations: unknown[] }) => block.citations)).toEqual([
    [quote("one [hidden] quote", 0), quote("second quote", 1)],
    [quote("third [hidden] quote", 2)],
  ]);
});

test("property: Chat audio is returned only when review leaves every text unchanged", async () => {
  const audio = { id: "audio_1", transcript: "hello", data: "sound", expires_at: 1 };
  const fields = (content: string) => chatChoice({ content, audio });
  const unchanged = await moderate("chat", fields("fine"));
  expect(unchanged.body.choices[0].message).toMatchObject({ content: "fine", audio });
  const changed = await moderate("chat", fields("a secret"));
  expect(changed.body.choices[0].message).toMatchObject({
    content: "a [hidden]",
    audio: { ...audio, data: "" },
  });
});

test("property: a review notice fills a Completions choice without text", async () => {
  const choice = { index: 0, text: "", finish_reason: "stop" };
  const { body, finalized, deliveryReviews } = await moderate(
    "completions",
    { choices: [choice] },
    (text) => `${text}notice`,
  );
  expect(finalized).toEqual(["UNKNOWN"]);
  expect(deliveryReviews).toMatchObject([{ reason: "NO_OUTPUT", measured: { usage } }]);
  expect(body.choices).toEqual([{ ...choice, text: "notice" }]);
});

test("property: a Gemini response without candidates is returned unchanged", async () => {
  const fields = { promptFeedback: { blockReason: "SAFETY" } };
  const result = await moderate("gemini", fields, () => "notice");
  expect(result.body).toEqual(envelope("gemini", fields));
});
